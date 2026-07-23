import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, get_current_user
from app.db.session import get_db
from app.schemas.menu_item import MenuItemCreate, MenuItemOut
from app.schemas.restaurant import RestaurantCreate, RestaurantOut, RestaurantUpdate
from app.services import menu_item_service, restaurant_service

router = APIRouter()


@router.post("", response_model=RestaurantOut, status_code=201)
def create_restaurant(
    data: RestaurantCreate,
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(get_current_user),
):
    return restaurant_service.create_restaurant(db, data, owner_id=current_user.user_id)


@router.get("", response_model=list[RestaurantOut])
def list_restaurants(
    cuisine_type: str | None = None,
    is_active: bool | None = None,
    db: Session = Depends(get_db),
):
    return restaurant_service.list_restaurants(db, cuisine_type=cuisine_type, is_active=is_active)


@router.get("/{restaurant_id}", response_model=RestaurantOut)
def get_restaurant(restaurant_id: uuid.UUID, db: Session = Depends(get_db)):
    return restaurant_service.get_restaurant_cached(db, restaurant_id)


@router.patch("/{restaurant_id}", response_model=RestaurantOut)
def update_restaurant(
    restaurant_id: uuid.UUID,
    data: RestaurantUpdate,
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(get_current_user),
):
    return restaurant_service.update_restaurant(
        db, restaurant_id, data, requester_id=current_user.user_id
    )


@router.post("/{restaurant_id}/menu-items", response_model=MenuItemOut, status_code=201)
def create_menu_item(
    restaurant_id: uuid.UUID,
    data: MenuItemCreate,
    db: Session = Depends(get_db),
    current_user: CurrentUser = Depends(get_current_user),
):
    return menu_item_service.create_menu_item(
        db, restaurant_id, data, requester_id=current_user.user_id
    )


@router.get("/{restaurant_id}/menu-items", response_model=list[MenuItemOut])
def list_menu_items(restaurant_id: uuid.UUID, db: Session = Depends(get_db)):
    return menu_item_service.list_menu_items_cached(db, restaurant_id)
