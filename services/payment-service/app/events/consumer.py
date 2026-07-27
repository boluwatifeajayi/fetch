import asyncio
import json
import logging
import uuid
from datetime import datetime, timezone

import aio_pika
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError

from opentelemetry import context as otel_context
from opentelemetry import trace
from opentelemetry.trace import SpanKind, StatusCode

from app.core import inbox, messaging, poison_metrics, schema_validator
from app.core.config import settings
from app.core.event_versioning import NormalizedOrderCreated, parse_order_created
from app.core.exceptions import ConflictError, NotFoundError
from app.core.logging import request_id_var
from app.core.metrics_worker import meter
from app.core.poison import (
    BusinessValidationError,
    MalformedPayloadError,
    PoisonCategory,
    PoisonMessageError,
    SchemaViolationError,
    UnknownEventTypeError,
)
from app.core.tracing_worker import propagator, tracer
from app.db.session import SessionLocal
from app.schemas.refund import RefundCreate
from app.schemas.transaction import TransactionCreate
from app.services import payment_service

logger = logging.getLogger(__name__)

QUEUE_NAME = "payment-service.saga-events"

payments_charged_total = meter.create_counter(
    "payments_charged_total", description="Payments successfully charged"
)
refunds_total = meter.create_counter("refunds_total", description="Compensating refunds issued")
retry_count_total = meter.create_counter(
    "retry_count_total", description="Messages routed to the transient-failure retry queue"
)
dlq_count_total = meter.create_counter("dlq_count_total", description="Messages dead-lettered")
inbox_duplicates_prevented_total = meter.create_counter(
    "inbox_duplicates_prevented_total", description="Redeliveries recognized and skipped by the inbox"
)
# Generic "how many events are actually moving through this system"
# counter — see messaging.py's events_published_total for the Dashboard
# 3 rationale. Incremented once per message actually delivered to this
# consumer, regardless of eventual outcome (duplicate, poison, success).
events_consumed_total = meter.create_counter(
    "events_consumed_total", description="Events received by this consumer"
)

# Dead-letter infrastructure. A message that keeps failing no longer
# vanishes silently or gets stuck retrying the main queue forever —
# after MAIN_QUEUE_ARGS' delivery limit is exceeded, RabbitMQ
# automatically routes it here instead, isolating it for inspection
# while normal processing continues unaffected. That auto-routing is
# now purely a safety net for when _on_message never gets to make its
# own classification decision (e.g. the consumer crashes mid-message);
# the normal path publishes here explicitly — see _send_to_dlq.
#
# Fanout, not topic: there's exactly one DLQ and we want every
# dead-lettered message in it regardless of which routing key it
# originally had (the original routing key is preserved in the message
# itself — see _send_to_dlq — since x-dead-letter-routing-key is unset).
DLX_EXCHANGE = "payment-service.dlx"
DLQ_NAME = "payment-service.dlq"

# x-delivery-limit counts REDELIVERIES, not total attempts (verified
# empirically) — a limit of 2 means the original delivery plus 2
# redeliveries, 3 total attempts, before RabbitMQ dead-letters it.
MAIN_QUEUE_ARGS = {
    "x-queue-type": "quorum",
    "x-delivery-limit": 2,
    "x-dead-letter-exchange": DLX_EXCHANGE,
}

# Delay-queue pattern for transient-failure retries: publish to
# RETRY_EXCHANGE, the message sits in RETRY_QUEUE_NAME until its TTL
# expires, then RabbitMQ dead-letters it back to the main saga exchange
# using its original routing key — landing it back on this queue for
# another attempt. See messaging.declare_retry_infrastructure.
RETRY_EXCHANGE = "payment-service.retry-exchange"
RETRY_QUEUE_NAME = "payment-service.retry.30s"
RETRY_DELAY_MS = 30_000

# How many times a transient failure gets routed to the retry queue
# before we give up and treat it the same as a permanent failure (DLQ).
# Without this, a message that always raises something transient-shaped
# would cycle main-queue -> retry-queue -> main-queue forever.
MAX_TRANSIENT_RETRIES = 3

# Errors where retrying later has a real chance of succeeding: DB
# connectivity/timeout issues. Anything not in this list — including
# every PoisonMessageError subclass — is treated as permanent. A
# conservative default on purpose: for a payments system, blindly
# retrying an unrecognized failure is riskier than surfacing it
# immediately via the DLQ for investigation.
TRANSIENT_EXCEPTION_TYPES = (OperationalError, DBAPIError, TimeoutError, ConnectionError)

# Set once in start_consumer(); used by _send_to_dlq to publish
# diagnostics-carrying messages directly rather than relying on
# RabbitMQ's implicit nack-triggered dead-lettering.
_dlx_exchange: aio_pika.abc.AbstractExchange | None = None

# Two independently-active consumers share this one process — the main
# saga-events queue and the DLQ — each needs its own consumer tag and
# in-flight counter so graceful shutdown can drain both without either
# blocking on the other.
_queue: aio_pika.abc.AbstractQueue | None = None
_consumer_tag: str | None = None
_in_flight_main = 0

_dlq_queue: aio_pika.abc.AbstractQueue | None = None
_dlq_consumer_tag: str | None = None
_in_flight_dlq = 0


def _is_transient(exc: BaseException) -> bool:
    return isinstance(exc, TRANSIENT_EXCEPTION_TYPES)


def _validate_contract(event: dict, routing_key: str) -> None:
    """Defense-in-depth: validates the raw event against its shared JSON
    Schema contract (see app/core/schema_validator.py) — independent of
    whatever ad-hoc field checks a handler also does below, in case
    another producer bypasses its own validation or an older service is
    still running. Wraps SchemaContractViolationError as
    SchemaViolationError so a contract breach flows through the exact
    same poison-message machinery (DLQ, inbox FAILED) as any other
    malformed event, with no new failure path to build."""
    schema_version = event.get("schemaVersion", 1)
    try:
        schema_validator.validate_event(routing_key, schema_version, event)
    except schema_validator.SchemaContractViolationError as exc:
        raise SchemaViolationError(str(exc)) from exc


def _charge_transactionally(
    event: dict, event_id: str, routing_key: str
) -> tuple[str, object | None, NormalizedOrderCreated | None]:
    """Runs on a worker thread (sync SQLAlchemy). Same inbox-pattern shape
    as _refund_transactionally below: claim the eventId, do the charge,
    and complete the inbox record all inside one DB transaction, so a
    message can never be recorded as handled without the transaction
    actually existing (or vice versa).

    Parsing (see app/core/event_versioning.py) deliberately happens
    *after* claim(), not before: claim() must run first so every
    order.created with a new eventId gets an inbox row regardless of
    whether it turns out to be poison — an unsupported schemaVersion or a
    missing field is exactly the kind of failure the inbox's FAILED
    status exists to make visible. Parsing before claiming would mean a
    version-violation never gets an inbox row at all, quietly undoing
    that guarantee.
    """
    db = SessionLocal()
    with tracer.start_as_current_span(
        "db.transaction.create", attributes={"db.system": "postgresql", "db.operation": "INSERT"}
    ) as span:
        try:
            outcome = inbox.claim(db, event_id, routing_key, event)
            if outcome is inbox.ClaimOutcome.DUPLICATE:
                return "duplicate", None, None

            _validate_contract(event, routing_key)
            parsed = parse_order_created(event)

            if parsed.amount <= 0:
                # Structurally fine, semantically not: a real business rule,
                # not a shape problem. This is what actually exercises
                # BusinessValidationFailure — everything else in this
                # handler is a shape/type concern, already resolved by the
                # parser.
                raise BusinessValidationError(f"transaction amount must be positive, got {parsed.amount}")

            span.set_attribute("order.id", parsed.order_id)
            data = TransactionCreate(order_id=parsed.order_id, amount=parsed.amount, currency=parsed.currency)

            try:
                transaction = payment_service.stage_transaction(db, data)
            except ConflictError:
                # transactions.order_id's unique constraint independently
                # guarantees this even if the inbox row were ever lost — but
                # under normal operation the inbox claim above already caught
                # it. Belt-and-suspenders, not the primary mechanism.
                inbox.complete(db, event_id)
                db.commit()
                return "duplicate", None, None

            inbox.complete(db, event_id)
            db.commit()
            db.refresh(transaction)
            return "charged", transaction, parsed
        except IntegrityError:
            # Lost a race with another delivery of the same event — someone
            # else's transaction already inserted this event_id and committed
            # first. Same outcome as "duplicate", just discovered at commit
            # time instead of the check above.
            db.rollback()
            return "duplicate", None, None
        except PoisonMessageError:
            db.rollback()
            raise
        except Exception as exc:
            span.record_exception(exc)
            span.set_status(StatusCode.ERROR)
            db.rollback()
            raise
        finally:
            db.close()


async def _handle_order_created(event: dict, event_id: str, routing_key: str, request_id: str) -> None:
    # Deliberately not caught here: an exception (including a
    # SchemaViolationError from an unsupported/missing schemaVersion —
    # see parse_order_created inside _charge_transactionally) propagates
    # out of this function and out of _on_message's try block, landing in
    # _handle_processing_failure — which classifies it and decides
    # retry-queue vs. dead-letter. If the transaction didn't commit, the
    # message must not be acked here, or a genuine failure would silently
    # lose the charge.
    outcome, transaction, parsed = await asyncio.to_thread(_charge_transactionally, event, event_id, routing_key)

    if outcome == "duplicate":
        inbox_duplicates_prevented_total.add(1, {"event_type": "order.created"})
        logger.info(f"event {event_id} already processed, skipping charge (idempotent)")
        return

    payments_charged_total.add(1)
    if parsed.schema_version == 1:
        logger.warning(
            f"order.created v1 received from {event.get('producer', 'unknown')} (event {event_id}) — "
            "deprecated, producer should migrate to v2 (see app/core/event_versioning.py)"
        )
    logger.info(
        f"order.created schemaVersion={parsed.schema_version} currency={parsed.currency} "
        f"for order {parsed.order_id} (event {event_id})"
    )
    logger.info(f"transaction {transaction.id} created for order {parsed.order_id} (event {event_id})")
    await messaging.publish_event(
        "payment.succeeded",
        {
            "orderId": parsed.order_id,
            "userId": event.get("userId"),
            "restaurantId": event.get("restaurantId"),
            "totalAmount": str(transaction.amount),
            "currency": transaction.currency,
            "transactionId": str(transaction.id),
            "requestId": request_id,
        },
        request_id,
    )
    # Anything else (a DB error, ...) is left to propagate — see
    # _on_message / _handle_processing_failure. Publishing payment.failed
    # here unconditionally, on the very first attempt, would declare the
    # charge dead before the configured retries even ran.


def _refund_transactionally(event: dict, event_id: str, routing_key: str) -> tuple[str, object | None]:
    """Runs on a worker thread (sync SQLAlchemy). Mirrors how production
    systems implement idempotent consumers under at-least-once delivery:
    claim the eventId via the shared inbox, do the refund, and complete
    the inbox record all inside one DB transaction — so either both
    happen or neither does, and a message can never be recorded as
    handled without the refund actually existing (or vice versa).
    """
    db = SessionLocal()
    with tracer.start_as_current_span(
        "db.refund.create", attributes={"db.system": "postgresql", "db.operation": "INSERT"}
    ) as span:
        try:
            outcome = inbox.claim(db, event_id, routing_key, event)
            if outcome is inbox.ClaimOutcome.DUPLICATE:
                return "duplicate", None

            _validate_contract(event, routing_key)

            try:
                order_id = event["orderId"]
            except KeyError as exc:
                raise SchemaViolationError(f"driver.assignment_failed missing required field: {exc}") from exc

            span.set_attribute("order.id", order_id)

            try:
                transaction = payment_service.get_transaction_for_order(db, order_id)
            except NotFoundError:
                # Nothing to refund — but the claim above already staged a
                # PROCESSING row; complete it anyway so a redelivery of this
                # exact event doesn't re-attempt the lookup forever.
                inbox.complete(db, event_id)
                db.commit()
                return "no_transaction", None

            refund = payment_service.stage_refund(
                db, transaction, RefundCreate(amount=transaction.amount, reason="driver assignment failed")
            )
            inbox.complete(db, event_id)
            db.commit()
            db.refresh(refund)
            return "refunded", refund
        except IntegrityError:
            # Lost a race with another delivery of the same event — someone
            # else's transaction already inserted this event_id and committed
            # first. Same outcome as "duplicate", just discovered at commit
            # time instead of the check above.
            db.rollback()
            return "duplicate", None
        except PoisonMessageError:
            db.rollback()
            raise
        except Exception as exc:
            span.record_exception(exc)
            span.set_status(StatusCode.ERROR)
            db.rollback()
            raise
        finally:
            db.close()


async def _handle_driver_assignment_failed(event: dict, event_id: str, routing_key: str, request_id: str) -> None:
    # Deliberately not caught here: an exception propagates out of this
    # function and out of _on_message's try block, landing in
    # _handle_processing_failure — which classifies it and decides
    # retry-queue vs. dead-letter. If the transaction didn't commit, the
    # message must not be acked here, or a genuine failure would silently
    # lose the refund.
    outcome, refund = await asyncio.to_thread(_refund_transactionally, event, event_id, routing_key)

    if outcome == "duplicate":
        inbox_duplicates_prevented_total.add(1, {"event_type": "driver.assignment_failed"})
        logger.info(f"event {event_id} already processed, skipping refund (idempotent)")
        return
    if outcome == "no_transaction":
        logger.warning(f"no transaction found for order {event.get('orderId')}, nothing to refund")
        return

    refunds_total.add(1)
    logger.info(f"refund {refund.id} created for order {event['orderId']} (event {event_id})")
    await messaging.publish_event(
        "payment.refunded",
        {"orderId": event["orderId"], "refundId": str(refund.id), "requestId": request_id},
        request_id,
    )


async def _send_to_dlq(
    original_routing_key: str, event: dict, event_id: str, category: PoisonCategory, reason: str
) -> None:
    """Publishes an enriched, diagnostics-carrying copy of the event
    straight to the dead-letter exchange, instead of relying on
    RabbitMQ's implicit nack-triggered dead-lettering — that path only
    gives a consumer x-death's bare metadata (a count and a generic
    reason string). Publishing it ourselves means the DLQ consumer gets
    the full incident report: category, human-readable reason, producer,
    schema version, and retry history, not just "it got rejected".
    """
    retry_meta = event.get("_retry", {})
    delivery_attempts = retry_meta.get("retryCount", 0) + 1
    now = datetime.now(timezone.utc).isoformat()
    first_seen_at = retry_meta.get("firstSeenAt") or now

    diagnostics = {
        "eventId": event_id,
        "eventType": original_routing_key,
        "producer": event.get("producer", "unknown"),
        "schemaVersion": event.get("schemaVersion", "unknown"),
        "failureCategory": category.value,
        "failureReason": reason,
        "deliveryAttempts": delivery_attempts,
        "firstSeenAt": first_seen_at,
        "failedAt": now,
    }

    if _dlx_exchange is None:
        dlq_count_total.add(1, {"category": category.value, "persisted": "false"})
        logger.error(
            f"DLX not connected — event {event_id} could not be persisted to the DLQ. "
            f"diagnostics={json.dumps(diagnostics)} payload={event}"
        )
        return

    enriched = {**event, "_poison": diagnostics}
    message = aio_pika.Message(
        body=json.dumps(enriched).encode(),
        content_type="application/json",
        delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
        headers={"x-request-id": event.get("requestId", "unknown")},
    )
    await _dlx_exchange.publish(message, routing_key=original_routing_key)
    dlq_count_total.add(1, {"category": category.value, "persisted": "true"})


def _mark_inbox_failed(event_id: str, error: str) -> None:
    """Best-effort: reflects a terminal (DLQ-bound) failure back onto the
    inbox row for operational visibility — "show me every FAILED event"
    becomes a query against inbox_events instead of scraping DLQ logs. A
    no-op if no row exists yet (e.g. the failure happened before claim()
    ever ran, such as a JSON parse error), so this never introduces a new
    way for _handle_processing_failure itself to fail."""
    db = SessionLocal()
    try:
        inbox.fail(db, event_id, error)
        db.commit()
    finally:
        db.close()


async def _handle_processing_failure(
    message: aio_pika.abc.AbstractIncomingMessage, event: dict, event_id: str, request_id: str, exc: Exception
) -> None:
    """Decides what happens to a message whose processing just raised:
    route it to the retry queue (transient, budget remaining), or send
    it to the DLQ with full diagnostics (a PoisonMessageError, an
    unclassified exception, or a transient error that's exhausted its
    retries)."""
    if isinstance(exc, PoisonMessageError):
        logger.error(f"poison message ({exc.category.value}) for event {event_id}: {exc}")
        await asyncio.to_thread(_mark_inbox_failed, event_id, str(exc))
        await _send_to_dlq(message.routing_key, event, event_id, exc.category, str(exc))
        await message.ack()
        return

    if _is_transient(exc):
        retry_meta = event.get("_retry", {})
        retry_count = retry_meta.get("retryCount", 0) + 1
        if retry_count <= MAX_TRANSIENT_RETRIES:
            first_seen_at = retry_meta.get("firstSeenAt") or datetime.now(timezone.utc).isoformat()
            retry_payload = {
                **event,
                "_retry": {"retryCount": retry_count, "firstSeenAt": first_seen_at, "lastError": str(exc)},
            }
            try:
                await messaging.publish_to_retry(message.routing_key, retry_payload, request_id)
            except Exception as publish_exc:
                # Couldn't hand off to the retry queue — fall back to an
                # immediate requeue on the main queue rather than lose
                # the message. Not the 30s delay we wanted, but still
                # bounded by the main queue's own x-delivery-limit.
                logger.error(
                    f"failed to route event {event_id} to retry queue ({publish_exc}), "
                    f"falling back to immediate requeue"
                )
                await message.nack(requeue=True)
                return
            retry_count_total.add(1, {"routing_key": message.routing_key})
            logger.warning(
                f"transient failure processing event {event_id} (attempt {retry_count}/{MAX_TRANSIENT_RETRIES}): "
                f"{exc} -> routed to retry queue for {RETRY_DELAY_MS // 1000}s"
            )
            # We've taken ownership of retrying it ourselves; remove the
            # original from the main queue so it isn't ALSO redelivered
            # by the quorum queue's own mechanism.
            await message.ack()
            return

        reason = f"exhausted {MAX_TRANSIENT_RETRIES} transient retries: {exc}"
        logger.error(f"event {event_id} {reason} — dead-lettering")
        await asyncio.to_thread(_mark_inbox_failed, event_id, reason)
        await _send_to_dlq(message.routing_key, event, event_id, PoisonCategory.UNEXPECTED_PROCESSING_ERROR, reason)
        await message.ack()
        return

    # Unclassified/unexpected exception — not one of our named poison
    # categories, and not a recognized transient type either.
    logger.error(f"unexpected failure processing event {event_id}: {exc} — dead-lettering")
    await asyncio.to_thread(_mark_inbox_failed, event_id, str(exc))
    await _send_to_dlq(message.routing_key, event, event_id, PoisonCategory.UNEXPECTED_PROCESSING_ERROR, str(exc))
    await message.ack()


async def _on_message(message: aio_pika.abc.AbstractIncomingMessage) -> None:
    event: dict = {}
    event_id = "unknown"
    request_id = "unknown"
    token = None
    # The publisher's span (see messaging.py / order-service's outbox
    # poller) is what put a traceparent on this message's headers —
    # extracting it here and starting this span as its child is what
    # keeps this one continuous trace across the async gap RabbitMQ sits
    # in, rather than starting a brand new disconnected trace for every
    # consumed message. otel_context.attach() (rather than a `with`
    # block) is used because asyncio.to_thread — how the actual
    # DB/business work below runs — propagates contextvars into its
    # worker thread automatically, and this needs to already be the
    # current context before that call happens.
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
        try:
            event = json.loads(message.body.decode())
        except Exception as exc:
            raise MalformedPayloadError(f"could not parse message body as JSON: {exc}") from exc

        request_id = (message.headers or {}).get("x-request-id") or event.get("requestId", "unknown")
        # Every event carries a publisher-assigned eventId; fall back to a
        # fresh one only for a message that somehow arrived without one
        # (shouldn't happen — every publisher in this system sets it — but
        # a fallback here means a missing eventId can never crash
        # processing, only skip deduplication for that one message).
        event_id = event.get("eventId") or str(uuid.uuid4())
        span.set_attribute("event.id", event_id)
        token = request_id_var.set(request_id)

        if message.routing_key == "order.created":
            logger.info(f"received order.created for order {event.get('orderId')} (event {event_id})")
            await _handle_order_created(event, event_id, message.routing_key, request_id)
        elif message.routing_key == "driver.assignment_failed":
            logger.info(f"received driver.assignment_failed for order {event.get('orderId')} (event {event_id})")
            await _handle_driver_assignment_failed(event, event_id, message.routing_key, request_id)
        else:
            raise UnknownEventTypeError(f"no handler registered for routing key '{message.routing_key}'")

        await message.ack()
    except Exception as exc:
        span.record_exception(exc)
        span.set_status(StatusCode.ERROR)
        await _handle_processing_failure(message, event, event_id, request_id, exc)
    finally:
        if token is not None:
            request_id_var.reset(token)
        otel_context.detach(otel_token)
        span.end()


async def _on_dlq_message(message: aio_pika.abc.AbstractIncomingMessage) -> None:
    # Always ack: this queue is the end of the line for this phase (no
    # retry, no requeue) — the whole point is to stop a bad message from
    # bouncing around forever and just make it visible. Replay tooling
    # can build on this consumer later without changing this ack policy;
    # replaying would mean re-publishing to the main exchange, not
    # touching this message.
    async with message.process():
        try:
            event = json.loads(message.body.decode())
        except Exception:
            event = {"raw_body": message.body.decode(errors="replace")}

        request_id = (message.headers or {}).get("x-request-id") or event.get("requestId", "unknown")
        token = request_id_var.set(request_id)
        try:
            poison_info = event.get("_poison")
            if poison_info:
                # Rich path: _send_to_dlq already classified and attached
                # full diagnostics before publishing this here.
                incident = poison_info
            else:
                # Safety-net path: RabbitMQ's own x-delivery-limit
                # dead-lettered this before our code ever got a chance to
                # classify it (e.g. the consumer crashed mid-message).
                # x-death is populated automatically by RabbitMQ every
                # time a message is dead-lettered: how many times, from
                # which queue, and why.
                death = (message.headers or {}).get("x-death", [])
                last_death = death[0] if death else {}
                now = datetime.now(timezone.utc).isoformat()
                incident = {
                    "eventId": event.get("eventId", "unknown"),
                    "eventType": message.routing_key,
                    "producer": event.get("producer", "unknown"),
                    "schemaVersion": event.get("schemaVersion", "unknown"),
                    "failureCategory": PoisonCategory.UNEXPECTED_PROCESSING_ERROR.value,
                    "failureReason": (
                        f"dead-lettered by RabbitMQ's delivery limit (reason="
                        f"{last_death.get('reason', 'unknown')}) — consumer never classified this"
                    ),
                    "deliveryAttempts": last_death.get("count", "unknown"),
                    "firstSeenAt": now,
                    "failedAt": now,
                }

            poison_metrics.record_poison(incident["failureCategory"], incident["producer"])
            logger.error(f"POISON MESSAGE CONFIRMED IN DLQ: {json.dumps(incident)} payload={event}")
        finally:
            request_id_var.reset(token)


async def _on_message_tracked(message: aio_pika.abc.AbstractIncomingMessage) -> None:
    global _in_flight_main
    _in_flight_main += 1
    try:
        await _on_message(message)
    finally:
        _in_flight_main -= 1


async def _on_dlq_message_tracked(message: aio_pika.abc.AbstractIncomingMessage) -> None:
    global _in_flight_dlq
    _in_flight_dlq += 1
    try:
        await _on_dlq_message(message)
    finally:
        _in_flight_dlq -= 1


async def start_consumer() -> None:
    global _dlx_exchange, _queue, _consumer_tag, _dlq_queue, _dlq_consumer_tag
    try:
        channel, exchange = await messaging.connect(settings.rabbitmq_url)

        queue = await channel.declare_queue(QUEUE_NAME, durable=True, arguments=MAIN_QUEUE_ARGS)
        await queue.bind(exchange, routing_key="order.created")
        await queue.bind(exchange, routing_key="driver.assignment_failed")
        _consumer_tag = await queue.consume(_on_message_tracked)
        _queue = queue
        logger.info(f"consuming saga events from RabbitMQ, queue={QUEUE_NAME}")

        await messaging.declare_retry_infrastructure(channel, RETRY_EXCHANGE, RETRY_QUEUE_NAME, RETRY_DELAY_MS)

        _dlx_exchange = await channel.declare_exchange(DLX_EXCHANGE, aio_pika.ExchangeType.FANOUT, durable=True)
        dlq = await channel.declare_queue(DLQ_NAME, durable=True)
        await dlq.bind(_dlx_exchange)
        _dlq_consumer_tag = await dlq.consume(_on_dlq_message_tracked)
        _dlq_queue = dlq
        logger.info(f"consuming dead-lettered events from RabbitMQ, queue={DLQ_NAME}")
    except Exception as exc:
        logger.warning(f"initial RabbitMQ connection failed — saga events will not be consumed until connected: {exc}")


async def stop_consumer() -> None:
    """Called during graceful shutdown: cancel() on both queues stops new
    deliveries without disrupting a handler already in flight, so the
    in-flight-counter drain below only ever waits for handlers that were
    already running when shutdown began. Bounded by a timeout since a
    stuck handler shouldn't block process exit forever. The retry queue
    (payment-service.retry.30s) needs no cancellation — it's a pure
    TTL/dead-letter mechanism, never actively consumed by this process."""
    if _queue is not None and _consumer_tag is not None:
        await _queue.cancel(_consumer_tag)
    if _dlq_queue is not None and _dlq_consumer_tag is not None:
        await _dlq_queue.cancel(_dlq_consumer_tag)

    loop = asyncio.get_event_loop()
    deadline = loop.time() + 5
    while (_in_flight_main > 0 or _in_flight_dlq > 0) and loop.time() < deadline:
        await asyncio.sleep(0.1)
