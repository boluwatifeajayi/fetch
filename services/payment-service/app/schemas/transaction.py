import uuid
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict


class TransactionCreate(BaseModel):
    order_id: str
    amount: Decimal
    currency: str = "USD"


class TransactionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    order_id: str
    amount: Decimal
    currency: str
    status: str
    stripe_payment_intent_id: str
    created_at: datetime
