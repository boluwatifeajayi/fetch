import uuid
from datetime import datetime, timezone

from sqlalchemy import String, DateTime, ForeignKey
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Assignment(Base):
    __tablename__ = "assignments"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)

    # References order-service's Order.id — plain string, never a real FK
    # (different service, different database). Not validated against
    # order-service in this phase; we trust the caller.
    order_id: Mapped[str] = mapped_column(String, nullable=False, index=True, unique=True)

    # Real FK is fine here — Driver lives in this same driver_db.
    driver_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), ForeignKey("drivers.id"), nullable=False)

    # Single-status stub for Phase 1 — not a full state machine like
    # order-service's OrderStatus, since assignments don't have a
    # meaningful lifecycle yet beyond "a driver got assigned."
    status: Mapped[str] = mapped_column(String, nullable=False, default="ASSIGNED")

    assigned_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc)
    )
