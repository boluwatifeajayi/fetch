import logging
import uuid

from sqlalchemy.orm import Session

from app.core.exceptions import NotFoundError
from app.models.driver import Driver
from app.schemas.driver import DriverCreate, DriverLocationUpdate

logger = logging.getLogger(__name__)


def create_driver(db: Session, data: DriverCreate) -> Driver:
    driver = Driver(**data.model_dump())
    db.add(driver)
    db.commit()
    db.refresh(driver)
    logger.info(f"driver {driver.id} registered")
    return driver


def update_driver_location(db: Session, driver_id: uuid.UUID, data: DriverLocationUpdate) -> Driver:
    driver = get_driver(db, driver_id)
    driver.current_lat = data.current_lat
    driver.current_lng = data.current_lng
    db.commit()
    db.refresh(driver)
    return driver


def get_driver(db: Session, driver_id: uuid.UUID) -> Driver:
    driver = db.get(Driver, driver_id)
    if driver is None:
        raise NotFoundError(f"Driver {driver_id} not found")
    return driver


def list_available_drivers(db: Session) -> list[Driver]:
    return db.query(Driver).filter(Driver.is_available.is_(True)).all()
