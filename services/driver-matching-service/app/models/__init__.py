# Importing every model here ensures they're all registered on Base's
# mapper registry before Alembic autogenerate inspects Base.metadata.
from app.models.driver import Driver  # noqa: F401
from app.models.assignment import Assignment  # noqa: F401
