import type { Logger } from 'pino';

export interface RetryOptions {
  /** Retry attempts after the first try. 3 retries = 4 attempts total. */
  retries?: number;
  /** Hard per-attempt timeout — a hung downstream gets cancelled, not waited out. */
  timeoutMs?: number;
  /** First backoff delay; doubles every attempt (100ms, 200ms, 400ms, ...). */
  baseDelayMs?: number;
  /** Optional: only used for structured logging, not required to retry. */
  log?: Logger;
}

const DEFAULTS: Required<Omit<RetryOptions, 'log'>> = {
  retries: 3,
  timeoutMs: 2000,
  baseDelayMs: 100,
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(input: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Retries transient failures — timeouts, connection errors, 5xx responses —
// with exponential backoff so a fleet of callers doesn't all hammer the
// downstream at the exact same moment. Only safe to use on idempotent
// requests (GET); never wrap a POST/PATCH with this without also making
// the downstream operation idempotent (e.g. via an idempotency key).
export async function fetchWithRetry(
  input: string,
  init: RequestInit = {},
  options: RetryOptions = {}
): Promise<Response> {
  const { retries, timeoutMs, baseDelayMs, log } = { ...DEFAULTS, ...options };

  let attempt = 0;
  for (;;) {
    try {
      const response = await fetchWithTimeout(input, init, timeoutMs);
      if (response.status >= 500 && attempt < retries) {
        const delay = baseDelayMs * 2 ** attempt;
        log?.warn({ url: input, status: response.status, attempt: attempt + 1, delayMs: delay }, 'retrying after 5xx response');
        attempt++;
        await sleep(delay);
        continue;
      }
      return response;
    } catch (error) {
      if (attempt >= retries) {
        throw error;
      }
      const delay = baseDelayMs * 2 ** attempt;
      const reason = error instanceof Error && error.name === 'AbortError' ? 'timeout' : (error as Error).message;
      log?.warn({ url: input, reason, attempt: attempt + 1, delayMs: delay }, 'retrying after failed request');
      attempt++;
      await sleep(delay);
    }
  }
}
