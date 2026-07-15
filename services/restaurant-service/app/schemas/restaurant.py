import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict


class RestaurantCreate(BaseModel):
    name: str
    address: str
    cuisine_type: str


class RestaurantUpdate(BaseModel):
    # All optional: PATCH is a partial update, only provided fields change.
    name: str | None = None
    address: str | None = None
    cuisine_type: str | None = None
    is_active: bool | None = None


class RestaurantOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    address: str
    cuisine_type: str
    is_active: bool
    owner_id: str
    created_at: datetime
