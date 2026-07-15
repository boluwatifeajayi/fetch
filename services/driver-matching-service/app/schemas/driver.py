import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict


class DriverCreate(BaseModel):
    name: str
    vehicle_type: str
    current_lat: float
    current_lng: float


class DriverLocationUpdate(BaseModel):
    current_lat: float
    current_lng: float


class DriverOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    vehicle_type: str
    is_available: bool
    current_lat: float
    current_lng: float
    updated_at: datetime
