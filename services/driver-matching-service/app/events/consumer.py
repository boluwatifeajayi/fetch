import asyncio
import json
import logging
import time

import aio_pika
from opentelemetry import context as otel_context
from opentelemetry import trace
from opentelemetry.trace import SpanKind, StatusCode

from app.core import messaging, schema_validator
from app.core.config import settings
from app.core.exceptions import ConflictError
from app.core.logging import request_id_var
from app.core.metrics_worker import meter
from app.core.tracing_worker import propagator, tracer
from app.db.session import SessionLocal
from app.schemas.assignment import AssignmentCreate
from app.services import assignment_service

logger = logging.getLogger(__name__)

QUEUE_NAME = "driver-matching-service.saga-events"

assignment_success_total = meter.create_counter(
    "assignment_success_total", description="Orders successfully assigned a driver"
)
assignment_failure_total = meter.create_counter(
    "assignment_failure_total", description="Orders that failed to get a driver assigned"
)
# Time from receiving payment.succeeded to publishing driver.assigned or
# driver.assignment_failed — the whole matching decision, not just the
# DB write (that's db.assignment.create's job, in the trace).
matching_latency_seconds = meter.create_histogram(
    "matching_latency_seconds", description="Time to decide and publish a driver match outcome", unit="s"
)
events_consumed_total = meter.create_counter(
    "events_consumed_total", description="Events received by this consumer"
)

_queue: aio_pika.abc.AbstractQueue | None = None
_consumer_tag: str | None = None
_in_flight = 0


async def _handle_payment_succeeded(event: dict, request_id: str) -> None:
    match_start = time.monotonic()
    db = SessionLocal()
    try:
        order_id = event["orderId"]
        data = AssignmentCreate(order_id=order_id)
        # Started in the async function (not inside create_assignment
        # itself) so its context can be attached before dispatching to
        # the thread — asyncio.to_thread propagates contextvars into the
        # worker thread automatically, which is what lets this become the
        # active span for the DB write that happens there.
        db_span = tracer.start_span(
            "db.assignment.create",
            attributes={"db.system": "postgresql", "db.operation": "INSERT", "order.id": order_id},
        )
        db_token = otel_context.attach(trace.set_span_in_context(db_span))
        try:
            # assignment_service.* is sync SQLAlchemy — run off the event
            # loop so one slow DB call can't stall every other message/
            # request this process is handling.
            assignment = await asyncio.to_thread(assignment_service.create_assignment, db, data)
        except ConflictError as exc:
            if "already exists" in str(exc):
                # Redelivered message for an order we've already assigned
                # a driver to — idempotent no-op, not a failure.
                logger.info(f"order {order_id} already has an assignment, skipping (idempotent)")
                return
            # "No available drivers to assign" — a real saga failure.
            # This is the compensating-transaction trigger: payment-service
            # listens for this and issues a refund, order-service listens
            # for the refund and cancels the order.
            logger.warning(f"no drivers available for order {order_id}: {exc}")
            await messaging.publish_event(
                "driver.assignment_failed",
                {"orderId": order_id, "requestId": request_id, "reason": str(exc)},
                request_id,
            )
            assignment_failure_total.add(1, {"reason": "no_drivers_available"})
            matching_latency_seconds.record(time.monotonic() - match_start, {"outcome": "failure"})
            return
        finally:
            otel_context.detach(db_token)
            db_span.end()

        await messaging.publish_event(
            "driver.assigned",
            {"orderId": order_id, "driverId": str(assignment.driver_id), "requestId": request_id},
            request_id,
        )
        assignment_success_total.add(1)
        matching_latency_seconds.record(time.monotonic() - match_start, {"outcome": "success"})
    except Exception as exc:
        # Anything unexpected (not the two ConflictError cases above) —
        # treat it the same as "couldn't assign a driver" so the saga
        # still compensates rather than leaving the order stuck PENDING.
        logger.error(f"failed to assign driver for order {event.get('orderId')}: {exc}")
        await messaging.publish_event(
            "driver.assignment_failed",
            {"orderId": event.get("orderId"), "requestId": request_id, "reason": str(exc)},
            request_id,
        )
        assignment_failure_total.add(1, {"reason": "unexpected_error"})
        matching_latency_seconds.record(time.monotonic() - match_start, {"outcome": "failure"})
    finally:
        db.close()


async def _on_message(message: aio_pika.abc.AbstractIncomingMessage) -> None:
    # Default requeue=False: an exception here drops the message rather
    # than redelivering it forever. _handle_payment_succeeded already
    # catches its own failures and publishes driver.assignment_failed
    # instead of raising, so in practice this only fires for a message
    # we can't even parse.
    async with message.process():
        try:
            event = json.loads(message.body.decode())
        except Exception as exc:
            logger.error(f"failed to parse saga event, dropping: {exc}")
            return

        request_id = (message.headers or {}).get("x-request-id") or event.get("requestId", "unknown")
        token = request_id_var.set(request_id)

        # The publisher's span (see messaging.py's publish_event) is what
        # put a traceparent on this message's headers — extracting it
        # here and starting this span as its child is what keeps this
        # one continuous trace across the async gap RabbitMQ sits in.
        parent_context = propagator.extract(dict(message.headers or {}))
        span = tracer.start_span(
            f"process {message.routing_key}",
            context=parent_context,
            kind=SpanKind.CONSUMER,
            attributes={"messaging.system": "rabbitmq", "messaging.destination": message.routing_key},
        )
        otel_token = otel_context.attach(trace.set_span_in_context(span, parent_context))
        events_consumed_total.add(1, {"routing_key": message.routing_key})
        try:
            # Defense-in-depth: validates against the shared JSON Schema
            # contract before doing anything with this event, in case the
            # producer's own pre-publish validation was bypassed or an
            # older service is still running. No DLQ/poison machinery in
            # this service (unlike payment-service) — a contract
            # violation here is treated the same as an unparseable
            # message: logged and dropped, not acted on.
            try:
                schema_validator.validate_event(
                    message.routing_key, event.get("schemaVersion", 1), event
                )
            except schema_validator.SchemaContractViolationError as exc:
                span.set_status(StatusCode.ERROR)
                logger.error(f"event failed schema contract validation, dropping: {exc}")
                return

            if message.routing_key == "payment.succeeded":
                logger.info(f"received payment.succeeded for order {event.get('orderId')}")
                await _handle_payment_succeeded(event, request_id)
            else:
                logger.warning(f"unhandled saga event routing key: {message.routing_key}")
        finally:
            request_id_var.reset(token)
            otel_context.detach(otel_token)
            span.end()


async def _on_message_tracked(message: aio_pika.abc.AbstractIncomingMessage) -> None:
    # message.process() inside _on_message already handles ack/nack —
    # this wrapper only exists so graceful shutdown can tell "handlers
    # still running" apart from "queue idle", the same in-flight-counter
    # pattern used on the Node side (order-service's consumer.ts).
    global _in_flight
    _in_flight += 1
    try:
        await _on_message(message)
    finally:
        _in_flight -= 1


async def start_consumer() -> None:
    global _queue, _consumer_tag
    try:
        channel, exchange = await messaging.connect(settings.rabbitmq_url)
        queue = await channel.declare_queue(QUEUE_NAME, durable=True)
        await queue.bind(exchange, routing_key="payment.succeeded")
        _consumer_tag = await queue.consume(_on_message_tracked)
        _queue = queue
        logger.info(f"consuming saga events from RabbitMQ, queue={QUEUE_NAME}")
    except Exception as exc:
        logger.warning(f"initial RabbitMQ connection failed — saga events will not be consumed until connected: {exc}")


async def stop_consumer() -> None:
    """Called during graceful shutdown: cancel() stops new deliveries on
    this queue without disrupting an _on_message invocation already in
    flight, so the in-flight-counter drain below only ever waits for
    handlers that were already running. Bounded by a timeout since a
    stuck handler shouldn't block process exit forever."""
    if _queue is not None and _consumer_tag is not None:
        await _queue.cancel(_consumer_tag)

    loop = asyncio.get_event_loop()
    deadline = loop.time() + 5
    while _in_flight > 0 and loop.time() < deadline:
        await asyncio.sleep(0.1)
