const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A token bucket, one per provider, that every outbound call must pass through.
 *
 * Bucket rather than fixed-window counting: a fixed window lets a burst at the
 * end of one window and the start of the next add up to double the limit, which
 * is exactly how free tiers get tripped. Refill is continuous, so the long-run
 * rate can never exceed `capacity` tokens per `capacity * refillIntervalMs`.
 *
 * Acquisitions are serialised through a promise chain: without it, N callers
 * that all find the bucket empty would wake at the same instant and each take a
 * token that only one of them was owed.
 */
export class TokenBucket {
  private tokens: number;
  private lastRefillAt: number;
  private queue: Promise<void> = Promise.resolve();

  /**
   * @param capacity     Maximum burst size, and the steady-state rate per window.
   * @param windowMs     Window the capacity refers to (60_000 for "per minute").
   */
  constructor(
    private readonly capacity: number,
    private readonly windowMs: number,
  ) {
    if (capacity <= 0) throw new Error('TokenBucket capacity must be positive');
    if (windowMs <= 0) throw new Error('TokenBucket windowMs must be positive');
    this.tokens = capacity;
    this.lastRefillAt = Date.now();
  }

  /** Milliseconds it takes to earn a single token back. */
  private get refillIntervalMs(): number {
    return this.windowMs / this.capacity;
  }

  /** Resolves once a token has been consumed, waiting if the bucket is empty. */
  acquire(): Promise<void> {
    const next = this.queue.then(() => this.take());
    // Keep the chain alive even if a waiter is cancelled upstream.
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Tokens currently available. Exposed for tests and diagnostics. */
  get available(): number {
    this.refill();
    return this.tokens;
  }

  private async take(): Promise<void> {
    this.refill();
    if (this.tokens < 1) {
      await sleep(Math.ceil((1 - this.tokens) * this.refillIntervalMs));
      this.refill();
    }
    this.tokens -= 1;
  }

  private refill(): void {
    const now = Date.now();
    const earned = (now - this.lastRefillAt) / this.refillIntervalMs;
    this.tokens = Math.min(this.capacity, this.tokens + earned);
    this.lastRefillAt = now;
  }
}
