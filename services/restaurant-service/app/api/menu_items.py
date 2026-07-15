import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, get_current_user
from app.db.session import get_db
from app.schemas.menu_item import MenuItemAvailability, MenuItemOut, MenuItemUpdate
from app.services import menu_item_service

router = APIRouter()


@router.patch("/{item_id}", response_model=MenuItemOut)
def update_menu_item(
    item_id: uuid.UUID,
    data: MenuItemUpdate,
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(get_current_user),
):
    return menu_item_service.update_menu_item(db, item_id, data, requester_id=current_user.user_id)


# No auth here by design: this is a service-to-service endpoint (order-service
# calls it with no user JWT in play), and it's on the hot path for placing an
# order, so it stays public, unauthenticated, and minimal.
@router.get("/{item_id}/availability", response_model=MenuItemAvailability)
def get_menu_item_availability(item_id: uuid.UUID, db: Session = Depends(get_db)):
    return menu_item_service.get_menu_item_availability(db, item_id)
