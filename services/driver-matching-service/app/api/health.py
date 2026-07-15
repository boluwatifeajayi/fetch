from fastapi import APIRouter
from datetime import datetime
import time

router = APIRouter()

start_time = time.time()

@router.get("")
def check_health():
    return {
        "status": "UP",
        "service": "driver-matching-service",
        "timestamp": datetime.utcnow().isoformat(),
        "uptime": time.time() - start_time
    }
