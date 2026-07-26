import uuid
from datetime import datetime, timezone

from sqlalchemy import String, DateTime, Numeric
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Transaction(Base):
    __tablename__ = "transactions"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)

    # References order-service's Order.id — plain string, never a real FK
    # (different service, different database). One transaction per order,
    # matching GET /payments/{order_id} returning a single record.
    order_id: Mapped[str] = mapped_column(String, nullable=False, unique=True, index=True)

    amount: Mapped[float] = mapped_column(Numeric(10, 2), nullable=False)

    # order.created didn't carry a currency at all until schemaVersion 2
    # (see app/core/event_versioning.py) — every event before that was
    # implicitly USD. default="USD" both backfills existing rows and
    # covers v1 events, which still don't send one.
    currency: Mapped[str] = mapped_column(String, nullable=False, default="USD", server_default="USD")

    # Stub-only values for now: always "succeeded" (see stripe_client.py).
    # Not an enum yet — no real failure/pending paths exist until Stripe
    # is actually wired in.
    status: Mapped[str] = mapped_column(String, nullable=False)

    stripe_payment_intent_id: Mapped[str] = mapped_column(String, nullable=False)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc)
    )
