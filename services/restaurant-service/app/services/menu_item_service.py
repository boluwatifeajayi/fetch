import logging
import uuid

from sqlalchemy.orm import Session

from app.core.exceptions import ForbiddenError, NotFoundError
from app.models.menu_item import MenuItem
from app.schemas.menu_item import MenuItemCreate, MenuItemUpdate
from app.services.restaurant_service import get_restaurant

logger = logging.getLogger(__name__)


def create_menu_item(
    db: Session, restaurant_id: uuid.UUID, data: MenuItemCreate, requester_id: str
) -> MenuItem:
    # Not spelled out in the endpoint list, but mutating a restaurant's menu
    # is a restaurant-owner action, same as PATCH /restaurants/{id} — so it
    # gets the same ownership check.
    restaurant = get_restaurant(db, restaurant_id)
    if restaurant.owner_id != requester_id:
        raise ForbiddenError("Only the restaurant owner can add menu items")

    item = MenuItem(**data.model_dump(), restaurant_id=restaurant_id)
    db.add(item)
    db.commit()
    db.refresh(item)
    logger.info(f"menu item {item.id} created for restaurant {restaurant_id}")
    return item


def list_menu_items(db: Session, restaurant_id: uuid.UUID) -> list[MenuItem]:
    # Confirms the restaurant exists (404s otherwise) before listing, even
    # though an unknown id would just return an empty list either way —
    # this gives callers a clearer signal than a silently empty menu.
    get_restaurant(db, restaurant_id)
    return db.query(MenuItem).filter(MenuItem.restaurant_id == restaurant_id).all()


def get_menu_item(db: Session, item_id: uuid.UUID) -> MenuItem:
    item = db.get(MenuItem, item_id)
    if item is None:
        raise NotFoundError(f"Menu item {item_id} not found")
    return item


def update_menu_item(
    db: Session, item_id: uuid.UUID, data: MenuItemUpdate, requester_id: str
) -> MenuItem:
    item = get_menu_item(db, item_id)
    if item.restaurant.owner_id != requester_id:
        raise ForbiddenError("Only the restaurant owner can update this menu item")

    for field, value in data.model_dump(exclude_unset=True).items():
        setattr(item, field, value)

    db.commit()
    db.refresh(item)
    return item


def get_menu_item_availability(db: Session, item_id: uuid.UUID) -> MenuItem:
    # This is the one endpoint order-service calls per order — the request
    # arrives with the same X-Request-ID the customer's original request
    # got at the gateway, so this log line ties back to that same order.
    logger.info(f"checking availability for menu item {item_id}")
    return get_menu_item(db, item_id)
