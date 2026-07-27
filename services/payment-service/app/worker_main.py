"""The worker half of the API/worker split: owns every piece of async
work payment-service does — the saga consumer (charges on order.created,
compensating refunds on driver.assignment_failed, publishing
payment.succeeded/failed/refunded). A genuinely separate process/
container from main.py's HTTP API, so either can be deployed, restarted,
or scaled independently — a flood of RabbitMQ events here never slows
down an HTTP response, and an API traffic spike never starves the saga
consumer of CPU.

No business HTTP surface at all, just /health/* (worker_health.py) and
/internal/poison-metrics — moved here from the API's diagnostics.py,
since poison-message tracking (app/core/poison_metrics.py) is in-process
state that only this process, the one that actually consumes and
classifies events, ever populates.
"""

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI

# Must be imported before anything that might create a span/metric —
# this process's own TracerProvider/MeterProvider, distinct from
# main.py's (see core/tracing_worker.py).
from app.core import tracing_worker  # noqa: F401
from app.core import metrics_worker  # noqa: F401
from app.core import messaging, poison_metrics
from app.core.logging import configure_logging
from app.core.metrics_worker import meter_provider
from app.core.tracing_worker import tracer_provider
from app.db.session import engine
from app.events.consumer import start_consumer, stop_consumer
from app import worker_health

logger = configure_logging("payment-service-worker")


@asynccontextmanager
async def lifespan(app: FastAPI):
    import asyncio

    asyncio.create_task(start_consumer())
    worker_health.mark_started()
    yield
    worker_health.mark_shutting_down()
    await stop_consumer()
    await messaging.close()
    engine.dispose()
    tracer_provider.shutdown()
    meter_provider.shutdown()


app = FastAPI(title="Payment Worker", lifespan=lifespan)

app.include_router(worker_health.router, prefix="/health", tags=["Health"])


@app.get("/internal/poison-metrics", tags=["Diagnostics"])
def get_poison_metrics():
    return {
        "windowSeconds": poison_metrics.WINDOW_SECONDS,
        "burstThreshold": poison_metrics.BURST_THRESHOLD,
        "counts": poison_metrics.get_counts(),
    }
