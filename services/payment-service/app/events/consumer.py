import asyncio
import json
import logging

import aio_pika

from app.core import messaging
from app.core.config import settings
from app.core.exceptions import ConflictError, NotFoundError
from app.core.logging import request_id_var
from app.db.session import SessionLocal
from app.schemas.refund import RefundCreate
from app.schemas.transaction import TransactionCreate
from app.services import payment_service

logger = logging.getLogger(__name__)

QUEUE_NAME = "payment-service.saga-events"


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
    except Exception as exc:
        logger.error(f"failed to charge payment for order {event.get('orderId')}: {exc}")
        await messaging.publish_event(
            "payment.failed",
            {"orderId": event.get("orderId"), "requestId": request_id, "reason": str(exc)},
            request_id,
        )
    finally:
        db.close()


async def _handle_driver_assignment_failed(event: dict, request_id: str) -> None:
    db = SessionLocal()
    try:
        order_id = event["orderId"]
        try:
            transaction = await asyncio.to_thread(payment_service.get_transaction_for_order, db, order_id)
        except NotFoundError:
            logger.warning(f"no transaction found for order {order_id}, nothing to refund")
            return
        refund = await asyncio.to_thread(
            payment_service.create_refund,
            db,
            transaction.id,
            RefundCreate(amount=transaction.amount, reason="driver assignment failed"),
        )
        await messaging.publish_event(
            "payment.refunded",
            {"orderId": order_id, "refundId": str(refund.id), "requestId": request_id},
            request_id,
        )
    except Exception as exc:
        logger.error(f"failed to refund payment for order {event.get('orderId')}: {exc}")
    finally:
        db.close()


async def _on_message(message: aio_pika.abc.AbstractIncomingMessage) -> None:
    # Default requeue=False: an exception here drops the message rather
    # than redelivering it forever. Both handlers already catch their own
    # failures and publish a *.failed / warning instead of raising, so in
    # practice this only fires for a message we can't even parse.
    async with message.process():
        try:
            event = json.loads(message.body.decode())
        except Exception as exc:
            logger.error(f"failed to parse saga event, dropping: {exc}")
            return

        request_id = (message.headers or {}).get("x-request-id") or event.get("requestId", "unknown")
        token = request_id_var.set(request_id)
        try:
            if message.routing_key == "order.created":
                logger.info(f"received order.created for order {event.get('orderId')}")
                await _handle_order_created(event, request_id)
            elif message.routing_key == "driver.assignment_failed":
                logger.info(f"received driver.assignment_failed for order {event.get('orderId')}")
                await _handle_driver_assignment_failed(event, request_id)
            else:
                logger.warning(f"unhandled saga event routing key: {message.routing_key}")
        finally:
            request_id_var.reset(token)


async def start_consumer() -> None:
    try:
        channel, exchange = await messaging.connect(settings.rabbitmq_url)
        queue = await channel.declare_queue(QUEUE_NAME, durable=True)
        await queue.bind(exchange, routing_key="order.created")
        await queue.bind(exchange, routing_key="driver.assignment_failed")
        await queue.consume(_on_message)
        logger.info(f"consuming saga events from RabbitMQ, queue={QUEUE_NAME}")
    except Exception as exc:
        logger.warning(f"initial RabbitMQ connection failed — saga events will not be consumed until connected: {exc}")
