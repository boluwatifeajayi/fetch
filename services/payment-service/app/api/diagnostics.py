from fastapi import APIRouter

from app.core import poison_metrics

router = APIRouter()


@router.get("/poison-metrics")
def get_poison_metrics():
    """Current poison-message counts within the sliding window, by
    category, by producer, and total. What Prometheus/Grafana (Part 7)
    would eventually scrape instead of a human reading this endpoint."""
    return {
        "windowSeconds": poison_metrics.WINDOW_SECONDS,
        "burstThreshold": poison_metrics.BURST_THRESHOLD,
        "counts": poison_metrics.get_counts(),
    }
