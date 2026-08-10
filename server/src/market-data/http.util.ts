/** An HTTP response the provider returned but we could not use. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`HTTP ${status} for ${url}: ${body.slice(0, 200)}`);
    this.name = 'HttpError';
  }

  /** 429 and 5xx are worth another attempt; 4xx generally is not. */
  get isRetryable(): boolean {
    return this.status === 429 || this.status >= 500;
  }
}

export interface FetchJsonOptions {
  timeoutMs?: number;
  /** Attempts after the first one. 0 disables retrying. */
  maxRetries?: number;
  headers?: Record<string, string>;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Backoff with jitter. The jitter matters more than the backoff: without it,
 * every symbol in the watchlist that failed on the same provider outage retries
 * in lockstep and reproduces the burst that caused the failure.
 */
const backoffMs = (attempt: number): number => {
  const base = Math.min(2 ** attempt * 250, 4_000);
  return base + Math.random() * base * 0.25;
};

/**
 * `fetch` with a timeout and bounded retries. Deliberately dependency-free —
 * Node 22+ ships `fetch`, and the retry policy here is small enough that axios
 * plus an interceptor stack would be more code, not less.
 *
 * Returns the parsed body as `unknown`: callers validate it with the Zod schema
 * for the shape they expect, so a provider changing its payload surfaces as a
 * clear validation error rather than as `undefined` deep in a calculation.
 */
export async function fetchJson(
  url: string,
  options: FetchJsonOptions = {},
): Promise<unknown> {
  const { timeoutMs = 10_000, maxRetries = 3, headers } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        throw new HttpError(response.status, url, await response.text());
      }

      return await response.json();
    } catch (error) {
      lastError = error;

      const retryable =
        error instanceof HttpError ? error.isRetryable : isTransient(error);
      if (!retryable || attempt === maxRetries) break;

      await sleep(backoffMs(attempt));
    }
  }

  throw lastError;
}

/** Network resets, DNS blips and timeouts are all worth retrying. */
function isTransient(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'TimeoutError') {
    return true;
  }
  return error instanceof TypeError || error instanceof Error;
}

/** Builds a URL with query params, skipping undefined values. */
export function buildUrl(
  base: string,
  path: string,
  params: Record<string, string | number | undefined>,
): string {
  const url = new URL(path, base.endsWith('/') ? base : `${base}/`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}
