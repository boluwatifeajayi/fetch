import asyncio
import json
import logging
import uuid

import aio_pika
from sqlalchemy.exc import IntegrityError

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
# redeliveries, 3 total attempts, before RabbitMQ dead-letters it.
MAIN_QUEUE_ARGS = {
    "x-queue-type": "quorum",
    "x-delivery-limit": 2,
    "x-dead-letter-exchange": DLX_EXCHANGE,
}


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
    # function, out of _on_message, and out of the `message.process()`
    # block in _on_message — which is what makes RabbitMQ retry (and,
    # eventually, dead-letter) rather than ack the message. If the
    # transaction didn't commit, the message must not be acknowledged, or
    # a genuine failure would silently lose the refund.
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


async def _on_message(message: aio_pika.abc.AbstractIncomingMessage) -> None:
    # requeue=True: on failure, RabbitMQ redelivers rather than dropping —
    # the main queue's x-delivery-limit (MAIN_QUEUE_ARGS) caps how many
    # times that happens before RabbitMQ automatically routes the message
    # to the DLX instead. We don't try to tell "this will never work" (a
    # malformed payload) apart from "this might work next time" (a DB
    # blip) here — same as many production systems can't reliably tell
    # those apart either — both just get retried up to the limit and
    # dead-lettered if they never succeed.
    async with message.process(requeue=True):
        # Not wrapped in its own try/except anymore: a message this
        # service can't even parse should retry-then-dead-letter same as
        # any other processing failure, not vanish silently on the first
        # attempt.
        event = json.loads(message.body.decode())

        request_id = (message.headers or {}).get("x-request-id") or event.get("requestId", "unknown")
        # Every event carries a publisher-assigned eventId; fall back to a
        # fresh one only for a message that somehow arrived without one
        # (shouldn't happen — every publisher in this system sets it —
        # but a fallback here means a missing eventId can never crash
        # processing, only skip deduplication for that one message).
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
            # and why (here, always "delivery_limit" — the only dead-letter
            # trigger this queue is configured for; no TTL, no explicit
            # queue-length limit).
            death = (message.headers or {}).get("x-death", [])
            last_death = death[0] if death else {}
            logger.error(
                f"DEAD-LETTERED event: routingKey={message.routing_key} "
                f"eventId={event.get('eventId', 'unknown')} orderId={event.get('orderId', 'unknown')} "
                f"deliveryAttempts={last_death.get('count', 'unknown')} "
                f"reason={last_death.get('reason', 'unknown')} "
                f"sourceQueue={last_death.get('queue', 'unknown')} "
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

        dlx = await channel.declare_exchange(DLX_EXCHANGE, aio_pika.ExchangeType.FANOUT, durable=True)
        dlq = await channel.declare_queue(DLQ_NAME, durable=True)
        await dlq.bind(dlx)
        await dlq.consume(_on_dlq_message)
        logger.info(f"consuming dead-lettered events from RabbitMQ, queue={DLQ_NAME}")
    except Exception as exc:
        logger.warning(f"initial RabbitMQ connection failed — saga events will not be consumed until connected: {exc}")
