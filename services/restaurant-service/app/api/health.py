import time
from datetime import datetime

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.core.cache import ping_redis
from app.db.session import ping_database

router = APIRouter()

start_time = time.time()

# Flipped once by main.py's lifespan, after its own one-time startup
# sequence (loading auth-service's public key) completes — distinct from
# liveness (is the process alive) and readiness (are today's dependencies
# reachable). See the Health Checks README section for the full rationale.
_app_started = False
_shutting_down = False


def mark_started() -> None:
    global _app_started
    _app_started = True


def mark_shutting_down() -> None:
    global _shutting_down
    _shutting_down = True


def _uptime() -> float:
    return time.time() - start_time


@router.get("/live")
def get_liveness():
    return {
        "status": "UP",
        "service": "restaurant-service",
        "timestamp": datetime.utcnow().isoformat(),
        "uptime": _uptime(),
    }


@router.get("/startup")
def get_startup():
    status = "UP" if _app_started else "STARTING"
    body = {
        "status": status,
        "service": "restaurant-service",
        "timestamp": datetime.utcnow().isoformat(),
        "uptime": _uptime(),
    }
    return JSONResponse(status_code=200 if status == "UP" else 503, content=body)


def _check_postgres() -> dict:
    start = time.time()
    try:
        ping_database()
        return {"status": "UP", "critical": True, "latencyMs": (time.time() - start) * 1000}
    except Exception as exc:
        return {"status": "DOWN", "critical": True, "error": str(exc)}


def _check_redis() -> dict:
    # Non-critical: app/core/cache.py's own cache-aside helpers already
    # fail open on a Redis outage (fall back to Postgres) — readiness
    # would be lying if it took this service out of the load balancer
    # over a cache miss it's designed to tolerate.
    start = time.time()
    try:
        ping_redis()
        return {"status": "UP", "critical": False, "latencyMs": (time.time() - start) * 1000}
    except Exception as exc:
        return {"status": "DOWN", "critical": False, "error": str(exc)}


@router.get("/ready")
def get_readiness():
    if _shutting_down:
        body = {
            "status": "DOWN",
            "service": "restaurant-service",
            "timestamp": datetime.utcnow().isoformat(),
            "checks": {},
        }
        return JSONResponse(status_code=503, content=body)

    checks = {"postgres": _check_postgres(), "redis": _check_redis()}
    all_up = all((not c["critical"]) or c["status"] == "UP" for c in checks.values())
    body = {
        "status": "UP" if all_up else "DOWN",
        "service": "restaurant-service",
        "timestamp": datetime.utcnow().isoformat(),
        "checks": checks,
    }
    return JSONResponse(status_code=200 if all_up else 503, content=body)
