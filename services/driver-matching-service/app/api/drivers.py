import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.driver import DriverCreate, DriverLocationUpdate, DriverOut
from app.services import driver_service

router = APIRouter()


@router.post("", response_model=DriverOut, status_code=201)
def register_driver(data: DriverCreate, db: Session = Depends(get_db)):
    return driver_service.create_driver(db, data)


@router.get("/available", response_model=list[DriverOut])
def list_available_drivers(db: Session = Depends(get_db)):
    return driver_service.list_available_drivers(db)


@router.patch("/{driver_id}/location", response_model=DriverOut)
def update_driver_location(driver_id: uuid.UUID, data: DriverLocationUpdate, db: Session = Depends(get_db)):
    return driver_service.update_driver_location(db, driver_id, data)
