import enum
from datetime import datetime, timezone

from sqlalchemy import JSON, DateTime, Enum, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class InboxStatus(str, enum.Enum):
    """Mirrors the lifecycle a production inbox typically tracks, not just
    a binary seen/unseen flag — RECEIVED and PROCESSING exist so a crash
    mid-handler is visible as "stuck", not silently indistinguishable from
    "never arrived", and FAILED exists so a message that was ultimately
    dead-lettered still leaves a queryable record here instead of just in
    the DLQ."""

    RECEIVED = "received"
    PROCESSING = "processing"
    PROCESSED = "processed"
    FAILED = "failed"


class InboxEvent(Base):
    """Consumer-side companion to order-service's outbox_events: every
    inbound saga event gets a row here before its business effect is
    applied, keyed by the producer-assigned eventId (primary key, not a
    separate `id` column) — a unique/primary-key constraint is what makes
    the "have I seen this exact event before?" check race-safe even if
    two deliveries of the same event are processed concurrently.

    Deliberately reusable across every consumer in this service (see
    app/core/inbox.py) rather than hand-rolled per handler — richer state
    than a plain dedup table buys replay tooling and operational
    visibility (e.g. "show me every FAILED event") that a bare processed/
    not-processed flag can't answer."""

    __tablename__ = "inbox_events"

    event_id: Mapped[str] = mapped_column(String, primary_key=True)

    routing_key: Mapped[str] = mapped_column(String, nullable=False)

    status: Mapped[InboxStatus] = mapped_column(
        Enum(InboxStatus, name="inbox_status", native_enum=False, length=20),
        nullable=False,
        default=InboxStatus.RECEIVED,
    )

    # The raw event body, kept for replay/audit — without this, a FAILED
    # row tells you *that* something broke but not what to reprocess.
    payload: Mapped[dict] = mapped_column(JSON, nullable=False)

    received_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc)
    )
    processed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # How many times we've attempted this event — a redelivery (crash
    # before ack, or a routed-then-exhausted retry) bumps this rather than
    # inserting a second row, since event_id is the primary key.
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    last_error: Mapped[str | None] = mapped_column(String, nullable=True)
