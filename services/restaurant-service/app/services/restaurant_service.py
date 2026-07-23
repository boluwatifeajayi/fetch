import logging
import uuid

from sqlalchemy.orm import Session

from app.core.cache import get_cached, invalidate, set_cached
from app.core.exceptions import ForbiddenError, NotFoundError
from app.models.restaurant import Restaurant
from app.schemas.restaurant import RestaurantCreate, RestaurantOut, RestaurantUpdate

logger = logging.getLogger(__name__)

# Restaurant details are read often and change rarely — a textbook
# cache-aside candidate. 5 minutes bounds staleness even if invalidation
# is ever missed; writes also invalidate explicitly below so updates show
# up immediately rather than waiting out the TTL.
RESTAURANT_CACHE_TTL_SECONDS = 300


def _restaurant_cache_key(restaurant_id: uuid.UUID) -> str:
    return f"restaurant:{restaurant_id}"


def create_restaurant(db: Session, data: RestaurantCreate, owner_id: str) -> Restaurant:
    restaurant = Restaurant(**data.model_dump(), owner_id=owner_id)
    db.add(restaurant)
    db.commit()
    db.refresh(restaurant)
    logger.info(f"restaurant {restaurant.id} created by owner {owner_id}")
    return restaurant


def list_restaurants(
    db: Session, cuisine_type: str | None = None, is_active: bool | None = None
) -> list[Restaurant]:
    query = db.query(Restaurant)
    if cuisine_type is not None:
        query = query.filter(Restaurant.cuisine_type == cuisine_type)
    if is_active is not None:
        query = query.filter(Restaurant.is_active == is_active)
    return query.all()


def get_restaurant(db: Session, restaurant_id: uuid.UUID) -> Restaurant:
    # Always hits Postgres directly — used for ownership checks and other
    # ops where correctness matters more than speed. GET /restaurants/{id}
    # itself goes through get_restaurant_cached below instead.
    restaurant = db.get(Restaurant, restaurant_id)
    if restaurant is None:
        raise NotFoundError(f"Restaurant {restaurant_id} not found")
    return restaurant


def get_restaurant_cached(db: Session, restaurant_id: uuid.UUID) -> dict:
    """Cache-aside read path for GET /restaurants/{id}: check Redis first;
    on a miss, fall back to Postgres and populate the cache before
    returning. Response shape matches RestaurantOut either way."""
    key = _restaurant_cache_key(restaurant_id)
    cached = get_cached(key)
    if cached is not None:
        logger.info(f"cache HIT for restaurant {restaurant_id}")
        return cached

    logger.info(f"cache MISS for restaurant {restaurant_id}, querying Postgres")
    restaurant = get_restaurant(db, restaurant_id)
    data = RestaurantOut.model_validate(restaurant).model_dump(mode="json")
    set_cached(key, data, RESTAURANT_CACHE_TTL_SECONDS)
    return data


def update_restaurant(
    db: Session, restaurant_id: uuid.UUID, data: RestaurantUpdate, requester_id: str
) -> Restaurant:
    restaurant = get_restaurant(db, restaurant_id)
    if restaurant.owner_id != requester_id:
        raise ForbiddenError("Only the restaurant owner can update this restaurant")

    for field, value in data.model_dump(exclude_unset=True).items():
        setattr(restaurant, field, value)

    db.commit()
    db.refresh(restaurant)
    invalidate(_restaurant_cache_key(restaurant_id))
    logger.info(f"restaurant {restaurant.id} updated by owner {requester_id}, cache invalidated")
    return restaurant
