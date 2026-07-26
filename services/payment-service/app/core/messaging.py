import json
import logging
import uuid

import aio_pika

from app.core import schema_validator

logger = logging.getLogger(__name__)

# Shared by every service in the saga (order, payment, driver-matching,
# notification) — one topic exchange, routing keys namespaced by
# aggregate (order.*, payment.*, driver.*).
EXCHANGE_NAME = "saga-events"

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


async def connect(rabbitmq_url: str) -> tuple[aio_pika.abc.AbstractChannel, aio_pika.abc.AbstractExchange]:
    """Connects with aio-pika's robust connection, which automatically
    re-declares exchanges/queues/bindings/consumers after a reconnect —
    verified empirically before relying on it, since that's not obvious
    from the docs alone. Returns (channel, exchange) so the caller can
    declare its own queue/bindings without redeclaring the exchange."""
    global _connection, _channel, _exchange
    _connection = await aio_pika.connect_robust(rabbitmq_url)
    _channel = await _connection.channel()
    _exchange = await _channel.declare_exchange(EXCHANGE_NAME, aio_pika.ExchangeType.TOPIC, durable=True)
    logger.info(f"connected to RabbitMQ at {rabbitmq_url}, exchange {EXCHANGE_NAME} ready")
    return _channel, _exchange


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
    try:
        message = aio_pika.Message(
            body=json.dumps(body).encode(),
            content_type="application/json",
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            headers={"x-request-id": request_id},
        )
        await _exchange.publish(message, routing_key=routing_key)
        logger.info(f"published {routing_key} for order {payload.get('orderId')} (eventId={event_id})")
    except Exception as exc:
        logger.warning(f"failed to publish {routing_key} (eventId={event_id}): {exc}")
