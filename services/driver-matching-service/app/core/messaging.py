import asyncio
import json
import logging
import uuid

import aio_pika
from opentelemetry import trace
from opentelemetry.trace import SpanKind, StatusCode

from app.core import schema_validator
from app.core.metrics_worker import meter
from app.core.tracing_worker import propagator, tracer

logger = logging.getLogger(__name__)

# Shared by every service in the saga (order, payment, driver-matching,
# notification) — one topic exchange, routing keys namespaced by
# aggregate (order.*, payment.*, driver.*).
EXCHANGE_NAME = "saga-events"

# Generic "how many events are actually moving through this system"
# counter, for Dashboard 3 (Messaging) — see payment-service's identical
# counter for the full rationale.
events_published_total = meter.create_counter(
    "events_published_total", description="Events successfully published to RabbitMQ"
)

# Which service produced an event, and the shape version of its payload.
# Consumers' poison-message diagnostics (see payment-service's
# app/core/poison.py) use `producer` to attribute failures to the
# service that emitted the bad event, not the one that choked on it —
# and `schemaVersion` is reserved for payload-shape migrations later.
PRODUCER = "driver-matching-service"
SCHEMA_VERSION = 1

_connection: aio_pika.abc.AbstractRobustConnection | None = None
_channel: aio_pika.abc.AbstractChannel | None = None
_exchange: aio_pika.abc.AbstractExchange | None = None


async def is_rabbitmq_connected() -> bool:
    """Readiness check for /health/ready — deliberately an ACTIVE probe,
    not `_connection.is_closed`. See payment-service's identical helper
    for the full rationale: verified live that RobustConnection hides
    reconnection from callers by design, so `.is_closed` stayed False
    for over 90 seconds after RabbitMQ was actually stopped."""
    if _connection is None or _connection.is_closed:
        return False
    try:
        channel = await asyncio.wait_for(_connection.channel(), timeout=2)
        await channel.close()
        return True
    except Exception:
        return False


async def connect(rabbitmq_url: str) -> tuple[aio_pika.abc.AbstractChannel, aio_pika.abc.AbstractExchange]:
    """Connects with aio-pika's robust connection, which automatically
    re-declares exchanges/queues/bindings/consumers after a reconnect —
    verified empirically before relying on it, since that's not obvious
    from the docs alone. Returns (channel, exchange) so the caller can
    declare its own queue/bindings without redeclaring the exchange."""
    global _connection, _channel, _exchange
    # heartbeat=5 (default is 60s) — see payment-service's identical
    # messaging.py for the full rationale: verified live that without
    # this, is_rabbitmq_connected() stayed stale for up to a minute
    # after RabbitMQ actually went down.
    _connection = await aio_pika.connect_robust(rabbitmq_url, heartbeat=5)
    _channel = await _connection.channel()
    _exchange = await _channel.declare_exchange(EXCHANGE_NAME, aio_pika.ExchangeType.TOPIC, durable=True)
    logger.info(f"connected to RabbitMQ at {rabbitmq_url}, exchange {EXCHANGE_NAME} ready")
    return _channel, _exchange


async def close() -> None:
    """Called during graceful shutdown, after the consumer has already
    been cancelled and any in-flight message handling has drained (see
    events/consumer.py's stop_consumer()) — closing the connection here
    just tears down the socket, it isn't responsible for stopping new
    deliveries itself."""
    global _connection, _channel, _exchange
    if _connection is not None:
        await _connection.close()
    _connection = None
    _channel = None
    _exchange = None


async def publish_event(routing_key: str, payload: dict, request_id: str) -> None:
    """Fire-and-forget by design: never raises, so a RabbitMQ blip can
    never fail the caller — whether that's an HTTP request or another
    saga step reacting to an event.

    Every event gets a fresh, globally unique eventId — distinct from
    requestId (which identifies the customer request that *caused* this
    event, and can span several events). eventId is what a consumer
    checks against its own processed_events table to tell "genuinely new
    event" apart from "RabbitMQ redelivered this because my ack didn't
    land" — at-least-once delivery means the same eventId can legitimately
    arrive more than once.
    """
    event_id = str(uuid.uuid4())
    if _exchange is None:
        logger.warning(f"RabbitMQ not connected, skipping publish of {routing_key} (eventId={event_id})")
        return
    body = {**payload, "eventId": event_id, "producer": PRODUCER, "schemaVersion": SCHEMA_VERSION}
    try:
        schema_validator.validate_event(routing_key, SCHEMA_VERSION, body)
    except schema_validator.SchemaContractViolationError as exc:
        logger.error(f"refusing to publish {routing_key} (eventId={event_id}): {exc}")
        return
    # This runs synchronously inside whatever handler called it, which
    # already has a live active span (the consumer span that reacted to
    # payment.succeeded — see events/consumer.py). This span becomes its
    # child, and its own context is what gets injected into the outgoing
    # message headers for the next consumer downstream.
    span = tracer.start_span(
        f"publish {routing_key}",
        kind=SpanKind.PRODUCER,
        attributes={"messaging.system": "rabbitmq", "messaging.destination": routing_key, "event.id": event_id},
    )
    try:
        headers = {"x-request-id": request_id}
        propagator.inject(headers, context=trace.set_span_in_context(span))
        message = aio_pika.Message(
            body=json.dumps(body).encode(),
            content_type="application/json",
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            headers=headers,
        )
        await _exchange.publish(message, routing_key=routing_key)
        events_published_total.add(1, {"routing_key": routing_key})
        logger.info(f"published {routing_key} for order {payload.get('orderId')} (eventId={event_id})")
    except Exception as exc:
        span.record_exception(exc)
        span.set_status(StatusCode.ERROR)
        logger.warning(f"failed to publish {routing_key} (eventId={event_id}): {exc}")
    finally:
        span.end()
