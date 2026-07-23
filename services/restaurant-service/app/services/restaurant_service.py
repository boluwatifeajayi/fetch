import logging
import uuid

from sqlalchemy.orm import Session

from app.core.exceptions import ForbiddenError, NotFoundError
from app.models.restaurant import Restaurant
from app.schemas.restaurant import RestaurantCreate, RestaurantUpdate

logger = logging.getLogger(__name__)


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
    restaurant = db.get(Restaurant, restaurant_id)
    if restaurant is None:
        raise NotFoundError(f"Restaurant {restaurant_id} not found")
    return restaurant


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
    return restaurant
