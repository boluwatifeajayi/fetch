import enum
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from app.models.inbox_event import InboxEvent, InboxStatus


class ClaimOutcome(str, enum.Enum):
    CLAIMED = "claimed"  # new or retryable delivery — go ahead and process it
    DUPLICATE = "duplicate"  # already reached PROCESSED — ack and no-op


def claim(db: Session, event_id: str, routing_key: str, payload: dict) -> ClaimOutcome:
    """Entry gate for the inbox pattern. Deliberately commits its own
    short transaction immediately, separate from the caller's business
    writes — the inbox row must durably exist as PROCESSING *before*
    business logic even runs, so a crash mid-handler (or an exception
    that rolls back the business attempt) leaves a real, queryable
    RECEIVED/PROCESSING record instead of silently vanishing along with
    the rolled-back work it was guarding. (An earlier version of this
    function staged the claim in the caller's own not-yet-committed
    transaction; verified live that a poison message's claim row
    disappeared entirely once its handler raised and rolled back — the
    opposite of the operational visibility this table exists for.)

    complete() is the counterpart that DOES belong in the caller's own
    transaction — it commits atomically with the business effect it
    guarded, since "the effect happened" and "this event is done" must
    never disagree.

    Any status other than PROCESSED (RECEIVED, PROCESSING — a prior
    attempt crashed before completing, or FAILED — a prior attempt was
    dead-lettered) is treated as safe and expected to reattempt; this is
    what lets a message routed to the retry queue, or redelivered after a
    crash, actually get reprocessed instead of being permanently stuck.
    """
    existing = db.get(InboxEvent, event_id)
    if existing is not None:
        if existing.status == InboxStatus.PROCESSED:
            return ClaimOutcome.DUPLICATE
        existing.status = InboxStatus.PROCESSING
        existing.attempts += 1
        db.commit()
        return ClaimOutcome.CLAIMED

    db.add(
        InboxEvent(
            event_id=event_id,
            routing_key=routing_key,
            payload=payload,
            status=InboxStatus.PROCESSING,
            attempts=1,
        )
    )
    db.commit()
    return ClaimOutcome.CLAIMED


def complete(db: Session, event_id: str) -> None:
    """Marks an event PROCESSED. Call this in the same transaction as the
    business write it guarded, right before commit — never after, or a
    crash in between could commit the business effect without ever
    recording that this event is done. Runs as a second, separate
    transaction from claim() (see claim()'s docstring) — SQLAlchemy opens
    a new transaction on this Session automatically now that claim()
    already committed its own."""
    row = db.get(InboxEvent, event_id)
    if row is not None:
        row.status = InboxStatus.PROCESSED
        row.processed_at = datetime.now(timezone.utc)


def fail(db: Session, event_id: str, error: str) -> None:
    """Marks an event FAILED — for operational visibility once a message
    has been dead-lettered, so it shows up here queryable by status
    instead of only existing as a DLQ message. Safe to call even if no
    inbox row exists yet (e.g. the failure happened before claim() ever
    ran, such as a JSON parse error) — a no-op in that case. Called from
    a fresh Session/transaction in practice (see consumer.py's
    _mark_inbox_failed), well after claim()'s own commit, so the row it's
    updating is always durably there to find."""
    row = db.get(InboxEvent, event_id)
    if row is not None:
        row.status = InboxStatus.FAILED
        row.last_error = error
