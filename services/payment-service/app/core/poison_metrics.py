import logging
import time
from collections import defaultdict, deque

logger = logging.getLogger(__name__)

# Sliding-window counters, in-memory only: (dimension) -> timestamps of
# poison messages seen in the last WINDOW_SECONDS. Resets on restart,
# single-process only — good enough to answer "is something clearly
# wrong right now" without any extra infrastructure. Prometheus/Grafana
# (Part 7) replace this with something durable and multi-instance-aware;
# this is deliberately the "even simple in-memory counts for now" version.
WINDOW_SECONDS = 300  # 5 minutes

# Deliberately low so a burst is easy to trigger/demo without publishing
# 100 messages by hand. A real deployment would tune this way up (or,
# better, replace this whole module with proper metrics).
BURST_THRESHOLD = 5

_events: dict[str, deque[float]] = defaultdict(deque)


def _prune(key: str, now: float) -> None:
    dq = _events[key]
    while dq and now - dq[0] > WINDOW_SECONDS:
        dq.popleft()


def record_poison(category: str, producer: str) -> None:
    """Call once per poison message. Tracks three dimensions at once —
    by category, by producer, and overall — since "100 SchemaViolation",
    "everything from order-service", and "a spike after a deploy" are
    three different questions with three different answers."""
    now = time.monotonic()
    for key in (f"category:{category}", f"producer:{producer}", "total"):
        _prune(key, now)
        _events[key].append(now)
        count = len(_events[key])
        if count == BURST_THRESHOLD:
            logger.error(
                f"POISON BURST DETECTED: {key} reached {count} failures "
                f"in the last {WINDOW_SECONDS}s window"
            )


def get_counts() -> dict[str, int]:
    """Current count per dimension within the window — what a
    /internal/poison-metrics endpoint or a future Prometheus scrape
    would read."""
    now = time.monotonic()
    result = {}
    for key in list(_events.keys()):
        _prune(key, now)
        result[key] = len(_events[key])
    return result
