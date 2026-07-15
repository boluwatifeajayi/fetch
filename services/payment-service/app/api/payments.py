import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.refund import RefundCreate, RefundOut
from app.schemas.transaction import TransactionCreate, TransactionOut
from app.services import payment_service

router = APIRouter()


@router.post("", response_model=TransactionOut, status_code=201)
def create_payment(data: TransactionCreate, db: Session = Depends(get_db)):
    return payment_service.create_transaction(db, data)


@router.get("/{order_id}", response_model=TransactionOut)
def get_payment(order_id: str, db: Session = Depends(get_db)):
    return payment_service.get_transaction_for_order(db, order_id)


@router.post("/{id}/refund", response_model=RefundOut, status_code=201)
def refund_payment(id: uuid.UUID, data: RefundCreate, db: Session = Depends(get_db)):
    return payment_service.create_refund(db, id, data)
