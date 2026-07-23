import asyncio
import logging

import httpx

logger = logging.getLogger(__name__)


# Retries transient failures — timeouts, connection errors, 5xx responses —
# with exponential backoff so a fleet of callers doesn't all hammer the
# downstream at the exact same moment. Only safe to use on idempotent
# requests (GET); never wrap a POST/PATCH with this without also making
# the downstream operation idempotent (e.g. via an idempotency key).
async def get_with_retry(
    client: httpx.AsyncClient,
    url: str,
    *,
    retries: int = 3,
    timeout: float = 2.0,
    base_delay: float = 0.2,
) -> httpx.Response:
    attempt = 0
    while True:
        try:
            response = await client.get(url, timeout=timeout)
            if response.status_code >= 500 and attempt < retries:
                delay = base_delay * (2**attempt)
                logger.warning(
                    f"GET {url} returned {response.status_code}, retrying in {delay:.2f}s (attempt {attempt + 1})"
                )
                attempt += 1
                await asyncio.sleep(delay)
                continue
            return response
        except (httpx.TimeoutException, httpx.ConnectError) as exc:
            if attempt >= retries:
                raise
            delay = base_delay * (2**attempt)
            logger.warning(f"GET {url} failed ({exc}), retrying in {delay:.2f}s (attempt {attempt + 1})")
            attempt += 1
            await asyncio.sleep(delay)
