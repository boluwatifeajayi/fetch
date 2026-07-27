"""The worker half of the API/worker split: owns every piece of async
work driver-matching-service does — the saga consumer (assigns a driver
on payment.succeeded, publishing driver.assigned/
driver.assignment_failed). A genuinely separate process/container from
main.py's HTTP API, so either can be deployed, restarted, or scaled
independently.

No business HTTP surface at all, just /health/* (worker_health.py).
"""

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI

# Must be imported before anything that might create a span/metric —
# this process's own TracerProvider/MeterProvider, distinct from
# main.py's (see core/tracing_worker.py).
from app.core import tracing_worker  # noqa: F401
from app.core import metrics_worker  # noqa: F401
from app.core import messaging
from app.core.logging import configure_logging
from app.core.metrics_worker import meter_provider
from app.core.tracing_worker import tracer_provider
from app.db.session import engine
from app.events.consumer import start_consumer, stop_consumer
from app import worker_health

logger = configure_logging("driver-matching-service-worker")


@asynccontextmanager
async def lifespan(app: FastAPI):
    asyncio.create_task(start_consumer())
    worker_health.mark_started()
    yield
    worker_health.mark_shutting_down()
    await stop_consumer()
    await messaging.close()
    engine.dispose()
    tracer_provider.shutdown()
    meter_provider.shutdown()


app = FastAPI(title="Driver Matching Worker", lifespan=lifespan)

app.include_router(worker_health.router, prefix="/health", tags=["Health"])
