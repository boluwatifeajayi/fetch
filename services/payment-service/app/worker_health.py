import asyncio
import time
from datetime import datetime

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.core.messaging import is_rabbitmq_connected
from app.db.session import ping_database

router = APIRouter()

start_time = time.time()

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
        "service": "payment-worker",
        "timestamp": datetime.utcnow().isoformat(),
        "uptime": _uptime(),
    }


@router.get("/startup")
def get_startup():
    status = "UP" if _app_started else "STARTING"
    body = {
        "status": status,
        "service": "payment-worker",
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


async def _check_rabbitmq() -> dict:
    return (
        {"status": "UP", "critical": True}
        if await is_rabbitmq_connected()
        else {"status": "DOWN", "critical": True, "error": "not connected"}
    )


@router.get("/ready")
async def get_readiness():
    if _shutting_down:
        body = {
            "status": "DOWN",
            "service": "payment-worker",
            "timestamp": datetime.utcnow().isoformat(),
            "checks": {},
        }
        return JSONResponse(status_code=503, content=body)

    checks = {
        "postgres": await asyncio.to_thread(_check_postgres),
        "rabbitmq": await _check_rabbitmq(),
    }
    all_up = all((not c["critical"]) or c["status"] == "UP" for c in checks.values())
    body = {
        "status": "UP" if all_up else "DOWN",
        "service": "payment-worker",
        "timestamp": datetime.utcnow().isoformat(),
        "checks": checks,
    }
    return JSONResponse(status_code=200 if all_up else 503, content=body)
