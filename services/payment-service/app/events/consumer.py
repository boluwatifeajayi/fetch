import asyncio
import json
import logging
import uuid
from datetime import datetime, timezone

import aio_pika
from sqlalchemy.exc import DBAPIError, IntegrityError, OperationalError

from app.core import messaging
from app.core.config import settings
from app.core.exceptions import ConflictError, NotFoundError
from app.core.logging import request_id_var
from app.db.session import SessionLocal
from app.models.processed_event import ProcessedEvent
from app.schemas.refund import RefundCreate
from app.schemas.transaction import TransactionCreate
from app.services import payment_service

logger = logging.getLogger(__name__)

QUEUE_NAME = "payment-service.saga-events"

# Dead-letter infrastructure. A message that keeps failing no longer
# vanishes silently (the old behavior: requeue=False on the first
# exception, dropped forever) or gets stuck retrying the main queue
# forever — after MAIN_QUEUE_ARGS' delivery limit is exceeded, RabbitMQ
# automatically routes it here instead, isolating it for inspection
# while normal processing continues unaffected.
#
# Fanout, not topic: there's exactly one DLQ and we want every
# dead-lettered message in it regardless of which routing key it
# originally had (the original routing key is preserved anyway, in the
# x-death header, since x-dead-letter-routing-key is left unset below).
DLX_EXCHANGE = "payment-service.dlx"
DLQ_NAME = "payment-service.dlq"

# x-delivery-limit counts REDELIVERIES, not total attempts (verified
# empirically) — a limit of 2 means the original delivery plus 2
# redeliveries, 3 total attempts, before RabbitMQ dead-letters it. This
# is now purely a safety net for the case _on_message never gets to make
# its own retry-vs-DLQ decision (e.g. the consumer process crashes
# mid-message) — the classify-and-route logic below handles the normal
# failure path.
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
# connectivity/timeout issues. Anything not in this list is treated as
# permanent — a conservative default on purpose, since for a payments
# system blindly retrying an unrecognized failure is riskier than
# surfacing it immediately via the DLQ for investigation.
TRANSIENT_EXCEPTION_TYPES = (OperationalError, DBAPIError, TimeoutError, ConnectionError)


def _is_transient(exc: BaseException) -> bool:
    return isinstance(exc, TRANSIENT_EXCEPTION_TYPES)


async def _handle_order_created(event: dict, request_id: str) -> None:
    db = SessionLocal()
    try:
        data = TransactionCreate(order_id=event["orderId"], amount=event["totalAmount"])
        try:
            # payment_service.* is sync SQLAlchemy — run off the event loop
            # so one slow DB call can't stall every other message/request
            # this process is handling.
            transaction = await asyncio.to_thread(payment_service.create_transaction, db, data)
        except ConflictError:
            # Redelivered message for an order we've already charged —
            # idempotent no-op, not a failure.
            logger.info(f"order {event['orderId']} already has a transaction, skipping (idempotent)")
            return
        await messaging.publish_event(
            "payment.succeeded",
            {
                "orderId": event["orderId"],
                "userId": event.get("userId"),
                "restaurantId": event.get("restaurantId"),
                "totalAmount": event["totalAmount"],
                "transactionId": str(transaction.id),
                "requestId": request_id,
            },
            request_id,
        )
        # Anything else (a malformed payload, a DB error, ...) is left to
        # propagate — see _on_message. Publishing payment.failed here
        # unconditionally, on the very first attempt, would declare the
        # charge dead before the configured retries even ran.
    finally:
        db.close()


def _refund_transactionally(event: dict, event_id: str) -> tuple[str, object | None]:
    """Runs on a worker thread (sync SQLAlchemy). Mirrors how production
    systems implement idempotent consumers under at-least-once delivery:
    check the eventId, do the refund, and record the eventId as processed
    all inside one DB transaction — so either both happen or neither does,
    and a message can never be recorded as handled without the refund
    actually existing (or vice versa).
    """
    db = SessionLocal()
    try:
        if db.get(ProcessedEvent, event_id) is not None:
            return "duplicate", None

        order_id = event["orderId"]
        try:
            transaction = payment_service.get_transaction_for_order(db, order_id)
        except NotFoundError:
            return "no_transaction", None

        refund = payment_service.stage_refund(
            db, transaction, RefundCreate(amount=transaction.amount, reason="driver assignment failed")
        )
        db.add(ProcessedEvent(event_id=event_id, routing_key="driver.assignment_failed"))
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
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


async def _handle_driver_assignment_failed(event: dict, event_id: str, request_id: str) -> None:
    # Deliberately not caught here: an exception propagates out of this
    # function and out of _on_message's try block, landing in
    # _handle_processing_failure — which classifies it and decides
    # retry-queue vs. dead-letter. If the transaction didn't commit, the
    # message must not be acked here, or a genuine failure would silently
    # lose the refund.
    outcome, refund = await asyncio.to_thread(_refund_transactionally, event, event_id)

    if outcome == "duplicate":
        logger.info(f"event {event_id} already processed, skipping refund (idempotent)")
        return
    if outcome == "no_transaction":
        logger.warning(f"no transaction found for order {event.get('orderId')}, nothing to refund")
        return

    logger.info(f"refund {refund.id} created for order {event['orderId']} (event {event_id})")
    await messaging.publish_event(
        "payment.refunded",
        {"orderId": event["orderId"], "refundId": str(refund.id), "requestId": request_id},
        request_id,
    )


async def _handle_processing_failure(
    message: aio_pika.abc.AbstractIncomingMessage, event: dict, event_id: str, request_id: str, exc: Exception
) -> None:
    """Decides what happens to a message whose processing just raised:
    route it to the retry queue (transient, budget remaining), or nack
    it without requeue so the main queue's own dead-letter-exchange
    sends it straight to the DLQ (permanent, or a transient error that's
    exhausted its retries)."""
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
            logger.warning(
                f"transient failure processing event {event_id} (attempt {retry_count}/{MAX_TRANSIENT_RETRIES}): "
                f"{exc} -> routed to retry queue for {RETRY_DELAY_MS // 1000}s"
            )
            # We've taken ownership of retrying it ourselves; remove the
            # original from the main queue so it isn't ALSO redelivered
            # by the quorum queue's own mechanism.
            await message.ack()
            return
        logger.error(
            f"event {event_id} exhausted {MAX_TRANSIENT_RETRIES} transient retries ({exc}) — dead-lettering"
        )
    else:
        logger.error(f"permanent failure processing event {event_id}: {exc} — dead-lettering")

    await message.nack(requeue=False)


async def _on_message(message: aio_pika.abc.AbstractIncomingMessage) -> None:
    try:
        event = json.loads(message.body.decode())
    except Exception as exc:
        # Can't even extract an eventId to log meaningfully — always
        # permanent, no point retrying bytes that will never parse.
        logger.error(f"failed to parse saga event, dead-lettering: {exc}")
        await message.nack(requeue=False)
        return

    request_id = (message.headers or {}).get("x-request-id") or event.get("requestId", "unknown")
    # Every event carries a publisher-assigned eventId; fall back to a
    # fresh one only for a message that somehow arrived without one
    # (shouldn't happen — every publisher in this system sets it — but a
    # fallback here means a missing eventId can never crash processing,
    # only skip deduplication for that one message).
    event_id = event.get("eventId") or str(uuid.uuid4())
    token = request_id_var.set(request_id)
    try:
        if message.routing_key == "order.created":
            logger.info(f"received order.created for order {event.get('orderId')} (event {event_id})")
            await _handle_order_created(event, request_id)
        elif message.routing_key == "driver.assignment_failed":
            logger.info(f"received driver.assignment_failed for order {event.get('orderId')} (event {event_id})")
            await _handle_driver_assignment_failed(event, event_id, request_id)
        else:
            logger.warning(f"unhandled saga event routing key: {message.routing_key}")
        await message.ack()
    except Exception as exc:
        await _handle_processing_failure(message, event, event_id, request_id, exc)
    finally:
        request_id_var.reset(token)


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
            # x-death is populated automatically by RabbitMQ every time a
            # message is dead-lettered: how many times, from which queue,
            # and why. "rejected" means the consumer explicitly nacked it
            # (a permanent failure, or a transient one that ran out of
            # retries); "delivery_limit" means it never even got a
            # classification decision — the quorum queue's own safety net
            # kicked in first (e.g. the consumer crashed mid-message).
            death = (message.headers or {}).get("x-death", [])
            last_death = death[0] if death else {}
            retry_info = event.get("_retry")
            retry_summary = (
                f" retryCount={retry_info['retryCount']} firstSeenAt={retry_info['firstSeenAt']} "
                f"lastError={retry_info['lastError']}"
                if retry_info
                else ""
            )
            logger.error(
                f"DEAD-LETTERED event: routingKey={message.routing_key} "
                f"eventId={event.get('eventId', 'unknown')} orderId={event.get('orderId', 'unknown')} "
                f"deliveryAttempts={last_death.get('count', 'unknown')} "
                f"reason={last_death.get('reason', 'unknown')} "
                f"sourceQueue={last_death.get('queue', 'unknown')}"
                f"{retry_summary} "
                f"payload={event}"
            )
        finally:
            request_id_var.reset(token)


async def start_consumer() -> None:
    try:
        channel, exchange = await messaging.connect(settings.rabbitmq_url)

        queue = await channel.declare_queue(QUEUE_NAME, durable=True, arguments=MAIN_QUEUE_ARGS)
        await queue.bind(exchange, routing_key="order.created")
        await queue.bind(exchange, routing_key="driver.assignment_failed")
        await queue.consume(_on_message)
        logger.info(f"consuming saga events from RabbitMQ, queue={QUEUE_NAME}")

        await messaging.declare_retry_infrastructure(channel, RETRY_EXCHANGE, RETRY_QUEUE_NAME, RETRY_DELAY_MS)

        dlx = await channel.declare_exchange(DLX_EXCHANGE, aio_pika.ExchangeType.FANOUT, durable=True)
        dlq = await channel.declare_queue(DLQ_NAME, durable=True)
        await dlq.bind(dlx)
        await dlq.consume(_on_dlq_message)
        logger.info(f"consuming dead-lettered events from RabbitMQ, queue={DLQ_NAME}")
    except Exception as exc:
        logger.warning(f"initial RabbitMQ connection failed — saga events will not be consumed until connected: {exc}")
