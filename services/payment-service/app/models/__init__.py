# Importing every model here ensures they're all registered on Base's
# mapper registry before Alembic autogenerate inspects Base.metadata.
from app.models.transaction import Transaction  # noqa: F401
from app.models.refund import Refund  # noqa: F401
from app.models.processed_event import ProcessedEvent  # noqa: F401
