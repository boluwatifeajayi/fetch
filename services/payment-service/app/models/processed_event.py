from datetime import datetime, timezone

from sqlalchemy import String, DateTime
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ProcessedEvent(Base):
    """Idempotency record for saga event consumers. eventId is the primary
    key (not a separate `id` column) — the whole point of this table is a
    fast, transaction-safe "have I seen this exact event before?" check,
    and a unique/primary-key constraint is what makes that check race-safe
    even if two deliveries of the same event are processed concurrently."""

    __tablename__ = "processed_events"

    event_id: Mapped[str] = mapped_column(String, primary_key=True)

    # Which routing key this event was — purely for debugging/auditing,
    # never used in the idempotency check itself.
    routing_key: Mapped[str] = mapped_column(String, nullable=False)

    processed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc)
    )
