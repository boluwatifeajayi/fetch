# Importing every model here ensures they're all registered on Base's
# mapper registry before relationship() string references (e.g.
# Mapped["MenuItem"]) get resolved, and before Alembic autogenerate
# inspects Base.metadata.
from app.models.restaurant import Restaurant  # noqa: F401
from app.models.menu_item import MenuItem  # noqa: F401
