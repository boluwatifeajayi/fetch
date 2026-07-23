import logging
import uuid

from sqlalchemy.orm import Session

from app.core.cache import get_cached, invalidate, set_cached
from app.core.exceptions import ForbiddenError, NotFoundError
from app.models.menu_item import MenuItem
from app.schemas.menu_item import MenuItemCreate, MenuItemOut, MenuItemUpdate
from app.services.restaurant_service import get_restaurant

logger = logging.getLogger(__name__)

# Same cache-aside reasoning as restaurant details: menus are read on
# every visit to a restaurant page but only change when the owner edits
# them. Writes below invalidate explicitly rather than waiting out the TTL.
MENU_ITEMS_CACHE_TTL_SECONDS = 300


def _menu_items_cache_key(restaurant_id: uuid.UUID) -> str:
    return f"restaurant:{restaurant_id}:menu-items"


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
    invalidate(_menu_items_cache_key(restaurant_id))
    logger.info(f"menu item {item.id} created for restaurant {restaurant_id}, cache invalidated")
    return item


def list_menu_items(db: Session, restaurant_id: uuid.UUID) -> list[MenuItem]:
    # Always hits Postgres directly — the cache-aside wrapper below is
    # what GET /restaurants/{id}/menu-items actually calls.
    # Confirms the restaurant exists (404s otherwise) before listing, even
    # though an unknown id would just return an empty list either way —
    # this gives callers a clearer signal than a silently empty menu.
    get_restaurant(db, restaurant_id)
    return db.query(MenuItem).filter(MenuItem.restaurant_id == restaurant_id).all()


def list_menu_items_cached(db: Session, restaurant_id: uuid.UUID) -> list[dict]:
    """Cache-aside read path for GET /restaurants/{id}/menu-items."""
    key = _menu_items_cache_key(restaurant_id)
    cached = get_cached(key)
    if cached is not None:
        logger.info(f"cache HIT for menu items of restaurant {restaurant_id}")
        return cached

    logger.info(f"cache MISS for menu items of restaurant {restaurant_id}, querying Postgres")
    items = list_menu_items(db, restaurant_id)
    data = [MenuItemOut.model_validate(item).model_dump(mode="json") for item in items]
    set_cached(key, data, MENU_ITEMS_CACHE_TTL_SECONDS)
    return data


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
    invalidate(_menu_items_cache_key(item.restaurant_id))
    logger.info(f"menu item {item.id} updated, cache invalidated for restaurant {item.restaurant_id}")
    return item


def get_menu_item_availability(db: Session, item_id: uuid.UUID) -> MenuItem:
    # Deliberately NOT cached: this is the price/availability check
    # order-service relies on when placing an order, so it must always
    # reflect Postgres, not a value that could be up to 5 minutes stale.
    # This is the one endpoint order-service calls per order — the request
    # arrives with the same X-Request-ID the customer's original request
    # got at the gateway, so this log line ties back to that same order.
    logger.info(f"checking availability for menu item {item_id}")
    return get_menu_item(db, item_id)
