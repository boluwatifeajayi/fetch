import contextvars
import json
import logging
import sys
from datetime import datetime, timezone

# Set by RequestIdMiddleware at the start of every request and read back
# here by the formatter — contextvars propagate across awaits within the
# same request's async task, so any log call anywhere in the handling of
# a request picks up that request's id automatically, no threading a
# requestId parameter through every function call.
request_id_var: contextvars.ContextVar[str] = contextvars.ContextVar("request_id", default="-")


class JSONFormatter(logging.Formatter):
    def __init__(self, service_name: str):
        super().__init__()
        self.service_name = service_name

    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "service": self.service_name,
            "requestId": request_id_var.get(),
            "level": record.levelname.lower(),
            "message": record.getMessage(),
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        if record.exc_info:
            payload["exc_info"] = self.formatException(record.exc_info)
        return json.dumps(payload)


def configure_logging(service_name: str) -> logging.Logger:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JSONFormatter(service_name))
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(logging.INFO)
    return logging.getLogger(service_name)
