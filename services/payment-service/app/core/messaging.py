import asyncio
import json
import logging
import uuid

import aio_pika
from opentelemetry import context as otel_context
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
# counters, for Dashboard 3 (Messaging) — deliberately independent of the
# business-specific counters elsewhere (payments_charged_total etc.):
# this counts every routing key uniformly, whether or not this service
# has a dedicated metric for what that particular event means.
events_published_total = meter.create_counter(
    "events_published_total", description="Events successfully published to RabbitMQ"
)

# Which service produced an event, and the shape version of its payload.
# Consumers' poison-message diagnostics (see app/core/poison.py) use
# `producer` to attribute failures to the service that emitted the bad
# event, not the one that choked on it — and `schemaVersion` is reserved
# for payload-shape migrations later.
PRODUCER = "payment-service"
SCHEMA_VERSION = 1

_connection: aio_pika.abc.AbstractRobustConnection | None = None
_channel: aio_pika.abc.AbstractChannel | None = None
_exchange: aio_pika.abc.AbstractExchange | None = None
_retry_exchange: aio_pika.abc.AbstractExchange | None = None


async def is_rabbitmq_connected() -> bool:
    """Readiness check for /health/ready. Deliberately an ACTIVE probe
    (open a throwaway channel, close it) rather than reading
    `_connection.is_closed` — verified live that RobustConnection hides
    reconnection from callers by design: after stopping RabbitMQ,
    `.is_closed` stayed False for over 90 seconds straight (the whole
    point of "robust" is that transient disconnects are invisible to
    application code), while opening a channel started failing within
    a few seconds and recovered correctly once RabbitMQ came back. The
    passive flag is fine for publish/consume code, which really does
    want to not care about transient reconnects — but it's the wrong
    signal for "is this actually connected right now."
    """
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
    # heartbeat=5 (default is 60s): is_rabbitmq_connected() above only
    # reflects reality once the connection itself notices it's dead —
    # verified live that with the default heartbeat, stopping RabbitMQ
    # left `_connection.is_closed` reporting False (stale) for up to a
    # minute, which would make /health/ready lie about readiness for
    # that whole window. A tighter heartbeat trades a little extra
    # keepalive traffic for detection within a few seconds instead.
    _connection = await aio_pika.connect_robust(rabbitmq_url, heartbeat=5)
    _channel = await _connection.channel()
    _exchange = await _channel.declare_exchange(EXCHANGE_NAME, aio_pika.ExchangeType.TOPIC, durable=True)
    logger.info(f"connected to RabbitMQ at {rabbitmq_url}, exchange {EXCHANGE_NAME} ready")
    return _channel, _exchange


async def close() -> None:
    """Called during graceful shutdown, after the saga-events and DLQ
    consumers have already been cancelled and drained (see
    events/consumer.py's stop_consumer()) — closing the connection here
    just tears down the socket, it isn't responsible for stopping new
    deliveries itself."""
    global _connection, _channel, _exchange, _retry_exchange
    if _connection is not None:
        await _connection.close()
    _connection = None
    _channel = None
    _exchange = None
    _retry_exchange = None


async def declare_retry_infrastructure(
    channel: aio_pika.abc.AbstractChannel, retry_exchange_name: str, retry_queue_name: str, ttl_ms: int
) -> None:
    """Sets up the delay-queue pattern used for transient-failure retries:
    a topic exchange + one TTL queue whose dead-letter-exchange points
    back at the main saga exchange.

    Deliberately publishing to (and binding this queue on) a SEPARATE
    exchange from the main saga-events exchange, using the event's
    original routing key both times — verified empirically that RabbitMQ
    preserves that routing key through the TTL-expiry dead-letter hop
    with no x-dead-letter-routing-key override needed, so the message
    lands back on the correct main queue automatically once its delay is
    up. No consumer ever reads from this queue directly; the TTL expiring
    *is* the mechanism.
    """
    global _retry_exchange
    _retry_exchange = await channel.declare_exchange(retry_exchange_name, aio_pika.ExchangeType.TOPIC, durable=True)
    retry_queue = await channel.declare_queue(
        retry_queue_name,
        durable=True,
        arguments={
            "x-message-ttl": ttl_ms,
            "x-dead-letter-exchange": EXCHANGE_NAME,
        },
    )
    await retry_queue.bind(_retry_exchange, routing_key="#")
    logger.info(f"retry queue {retry_queue_name} ready ({ttl_ms}ms delay -> back to {EXCHANGE_NAME})")


async def publish_to_retry(routing_key: str, payload: dict, request_id: str) -> None:
    """Routes an event to the retry queue to be redelivered after its
    TTL. Unlike publish_event, does NOT mint a fresh eventId — a retry is
    the same logical event delayed, not a new one, so the eventId (and
    therefore the idempotency check downstream) stays identical across
    retries. Raises rather than failing open: the caller has an
    in-flight message it needs to either hand off here or fall back to
    a different recovery path for, so it needs to know if this failed.
    """
    if _retry_exchange is None:
        raise RuntimeError("retry exchange not connected")
    message = aio_pika.Message(
        body=json.dumps(payload).encode(),
        content_type="application/json",
        delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
        headers={"x-request-id": request_id},
    )
    await _retry_exchange.publish(message, routing_key=routing_key)


async def publish_event(routing_key: str, payload: dict, request_id: str) -> None:
    """Fire-and-forget by design: never raises, so a RabbitMQ blip can
    never fail the caller — whether that's an HTTP request or another
    saga step reacting to an event.

    Every event gets a fresh, globally unique eventId — distinct from
    requestId (which identifies the customer request that *caused* this
    event, and can span several events). eventId is what a consumer
    checks against its own inbox_events table to tell "genuinely new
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
        # Fail fast: an event that doesn't match its own contract is
        # never published — RabbitMQ (and every consumer downstream)
        # never sees it. This is a bug in this service, not a transient
        # failure, so it's an error, not the warning-level log used for
        # a broker outage below.
        logger.error(f"refusing to publish {routing_key} (eventId={event_id}): {exc}")
        return

    # This runs synchronously inside whatever handler called it, which
    # already has a live active span (the consumer span that reacted to
    # order.created/driver.assignment_failed — see events/consumer.py).
    # This span becomes its child, and its own context is what gets
    # injected into the outgoing message headers for the next consumer
    # downstream.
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
