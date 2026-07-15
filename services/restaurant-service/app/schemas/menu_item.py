import uuid
from datetime import datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict


class MenuItemCreate(BaseModel):
    name: str
    description: str | None = None
    price: Decimal
    category: str
    is_available: bool = True


class MenuItemUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    price: Decimal | None = None
    is_available: bool | None = None
    category: str | None = None


class MenuItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    restaurant_id: uuid.UUID
    name: str
    description: str | None
    price: Decimal
    is_available: bool
    category: str
    created_at: datetime


# Deliberately minimal — this is the shape order-service polls on every
# order to confirm availability/price, so it stays cheap to compute and
# cheap to transfer.
class MenuItemAvailability(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    is_available: bool
    price: Decimal
