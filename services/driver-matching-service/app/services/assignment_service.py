import logging

from sqlalchemy.orm import Session

from app.core.exceptions import ConflictError, NotFoundError
from app.models.assignment import Assignment
from app.models.driver import Driver
from app.schemas.assignment import AssignmentCreate

logger = logging.getLogger(__name__)


def create_assignment(db: Session, data: AssignmentCreate) -> Assignment:
    # If this order arrived via order-service's normal flow, this request
    # carries the same X-Request-ID as the original "place order" call —
    # not automatic yet (order-service doesn't call this endpoint itself
    # in Phase 1), but the plumbing is ready for when it does.
    logger.info(f"creating driver assignment for order {data.order_id}")
    existing = db.query(Assignment).filter(Assignment.order_id == data.order_id).first()
    if existing is not None:
        raise ConflictError(f"An assignment already exists for order {data.order_id}")

    # TODO(phase 2): naive stub — just grabs *a* available driver, not the
    # *nearest* one. Real matching would compare the order's delivery
    # location against each available driver's (current_lat, current_lng)
    # and pick the closest, probably with a proper geospatial query
    # instead of loading every available driver into Python.
    driver = db.query(Driver).filter(Driver.is_available.is_(True)).first()
    if driver is None:
        raise ConflictError("No available drivers to assign")

    assignment = Assignment(order_id=data.order_id, driver_id=driver.id)
    driver.is_available = False
    db.add(assignment)
    db.commit()
    db.refresh(assignment)
    logger.info(f"assignment {assignment.id} created: driver {driver.id} -> order {data.order_id}")
    return assignment


def get_assignment_for_order(db: Session, order_id: str) -> Assignment:
    assignment = db.query(Assignment).filter(Assignment.order_id == order_id).first()
    if assignment is None:
        raise NotFoundError(f"No assignment found for order {order_id}")
    return assignment
