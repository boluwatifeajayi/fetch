import json
import logging

import redis

from app.core.config import settings

logger = logging.getLogger(__name__)

# Lazily created, reused across requests — a real connection pool, not one
# connection per call.
_client: redis.Redis | None = None


def _get_client() -> redis.Redis:
    global _client
    if _client is None:
        _client = redis.from_url(
            settings.redis_url,
            decode_responses=True,
            socket_connect_timeout=1,
            socket_timeout=1,
        )
    return _client


def ping_redis() -> None:
    """Raises on failure — see health.py. Deliberately separate from the
    fail-open helpers below: readiness needs to know the real state, not
    a swallowed None."""
    _get_client().ping()


def close_client() -> None:
    """Called from main.py's lifespan shutdown so the Redis connection
    pool doesn't get left dangling when the process exits."""
    global _client
    if _client is not None:
        _client.close()
        _client = None


# The cache is an optimization, not a dependency: every function here fails
# open (returns None / silently no-ops) instead of raising, so a Redis
# outage just means every request falls back to Postgres — it never takes
# restaurant-service down. Same philosophy as the retry/circuit-breaker
# work on the order-service side: a broken auxiliary shouldn't break the
# primary path.


def get_cached(key: str):
    try:
        raw = _get_client().get(key)
    except redis.RedisError as exc:
        logger.warning(f"cache GET failed for {key}, falling back to Postgres: {exc}")
        return None
    if raw is None:
        return None
    return json.loads(raw)


def set_cached(key: str, value, ttl_seconds: int) -> None:
    try:
        _get_client().set(key, json.dumps(value), ex=ttl_seconds)
    except redis.RedisError as exc:
        logger.warning(f"cache SET failed for {key}: {exc}")


def invalidate(key: str) -> None:
    try:
        _get_client().delete(key)
    except redis.RedisError as exc:
        logger.warning(f"cache invalidate failed for {key}: {exc}")
