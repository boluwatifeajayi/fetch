import logging
import uuid

from sqlalchemy.orm import Session

from app.core.exceptions import ConflictError, NotFoundError
from app.models.refund import Refund
from app.models.transaction import Transaction
from app.schemas.refund import RefundCreate
from app.schemas.transaction import TransactionCreate
from app.services import stripe_client

logger = logging.getLogger(__name__)


def stage_transaction(db: Session, data: TransactionCreate) -> Transaction:
    """Builds and stages a Transaction row (via db.add) without committing.
    Mirrors stage_refund below — exists so a caller that needs
    transactional control (the saga consumer, which must commit the
    transaction and its inbox record together in one atomic transaction)
    can compose this with other work instead of getting an implicit
    commit partway through."""
    existing = db.query(Transaction).filter(Transaction.order_id == data.order_id).first()
    if existing is not None:
        raise ConflictError(f"A transaction already exists for order {data.order_id}")

    # TODO(phase 2): this is where a real integration would call Stripe,
    # handle its failure modes (card declined, network error, webhook-based
    # async confirmation), and only mark the transaction "succeeded" once
    # Stripe actually confirms it — not synchronously, not unconditionally.
    intent = stripe_client.create_payment_intent(float(data.amount), data.order_id, data.currency)

    transaction = Transaction(
        order_id=data.order_id,
        amount=data.amount,
        currency=data.currency,
        status=intent["status"],
        stripe_payment_intent_id=intent["id"],
    )
    db.add(transaction)
    return transaction


def create_transaction(db: Session, data: TransactionCreate) -> Transaction:
    # If this arrived as part of the order flow, this carries the same
    # X-Request-ID as the original "place order" call — not automatic yet
    # (order-service doesn't call this endpoint itself in Phase 1), but the
    # plumbing is ready for when it does.
    logger.info(f"creating payment transaction for order {data.order_id}")
    transaction = stage_transaction(db, data)
    db.commit()
    db.refresh(transaction)
    logger.info(f"transaction {transaction.id} created for order {data.order_id}: {transaction.status}")
    return transaction


def get_transaction_for_order(db: Session, order_id: str) -> Transaction:
    transaction = db.query(Transaction).filter(Transaction.order_id == order_id).first()
    if transaction is None:
        raise NotFoundError(f"No transaction found for order {order_id}")
    return transaction


def get_transaction(db: Session, transaction_id: uuid.UUID) -> Transaction:
    transaction = db.get(Transaction, transaction_id)
    if transaction is None:
        raise NotFoundError(f"Transaction {transaction_id} not found")
    return transaction


def stage_refund(db: Session, transaction: Transaction, data: RefundCreate) -> Refund:
    """Builds and stages a Refund row (via db.add) without committing.
    Exists so a caller that needs transactional control — e.g. the saga
    consumer, which must commit the refund and its idempotency record
    together in one atomic transaction — can compose this with other
    work instead of getting an implicit commit partway through."""
    result = stripe_client.create_refund(transaction.stripe_payment_intent_id, float(data.amount))
    refund = Refund(
        transaction_id=transaction.id,
        amount=data.amount,
        reason=data.reason,
        status=result["status"],
    )
    db.add(refund)
    return refund


def create_refund(db: Session, transaction_id: uuid.UUID, data: RefundCreate) -> Refund:
    transaction = get_transaction(db, transaction_id)
    refund = stage_refund(db, transaction, data)
    db.commit()
    db.refresh(refund)
    logger.info(f"refund {refund.id} created for transaction {transaction.id}: {refund.status}")
    return refund
