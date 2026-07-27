import time
from datetime import datetime

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.db.session import ping_database

router = APIRouter()

start_time = time.time()

# Flipped once by main.py's lifespan, right before yield — see
# restaurant-service's identical-in-spirit health.py for the full
# rationale (distinct from liveness/readiness).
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
        "service": "driver-api",
        "timestamp": datetime.utcnow().isoformat(),
        "uptime": _uptime(),
    }


@router.get("/startup")
def get_startup():
    status = "UP" if _app_started else "STARTING"
    body = {
        "status": status,
        "service": "driver-api",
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


# No RabbitMQ check here anymore — the API process no longer owns any
# RabbitMQ connection at all (see worker_main.py): drivers.py/
# assignments.py's routes are pure Postgres CRUD, and everything that
# ever touched the broker directly (the saga consumer, publish_event)
# moved to the worker. Postgres is this process's only real dependency
# now.
@router.get("/ready")
def get_readiness():
    if _shutting_down:
        body = {
            "status": "DOWN",
            "service": "driver-api",
            "timestamp": datetime.utcnow().isoformat(),
            "checks": {},
        }
        return JSONResponse(status_code=503, content=body)

    checks = {"postgres": _check_postgres()}
    all_up = all((not c["critical"]) or c["status"] == "UP" for c in checks.values())
    body = {
        "status": "UP" if all_up else "DOWN",
        "service": "driver-api",
        "timestamp": datetime.utcnow().isoformat(),
        "checks": checks,
    }
    return JSONResponse(status_code=200 if all_up else 503, content=body)
