from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.schemas.assignment import AssignmentCreate, AssignmentOut
from app.services import assignment_service

router = APIRouter()


@router.post("", response_model=AssignmentOut, status_code=201)
def create_assignment(data: AssignmentCreate, db: Session = Depends(get_db)):
    return assignment_service.create_assignment(db, data)


@router.get("/{order_id}", response_model=AssignmentOut)
def get_assignment(order_id: str, db: Session = Depends(get_db)):
    return assignment_service.get_assignment_for_order(db, order_id)
