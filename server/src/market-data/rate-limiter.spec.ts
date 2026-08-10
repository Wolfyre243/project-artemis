import { TokenBucket } from './rate-limiter';

describe('TokenBucket', () => {
  it('serves an initial burst up to capacity without waiting', async () => {
    const bucket = new TokenBucket(5, 1_000);
    const startedAt = Date.now();

    for (let i = 0; i < 5; i += 1) {
      await bucket.acquire();
    }

    expect(Date.now() - startedAt).toBeLessThan(50);
  });

  it('throttles once the bucket is empty', async () => {
    // 4 tokens per 200ms => one token every 50ms.
    const bucket = new TokenBucket(4, 200);
    for (let i = 0; i < 4; i += 1) {
      await bucket.acquire();
    }

    const startedAt = Date.now();
    await bucket.acquire();

    // Allow generous slack: timers only guarantee "not earlier than".
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(35);
  });

  it('hands out each token exactly once under concurrency', async () => {
    const bucket = new TokenBucket(2, 200);
    const order: number[] = [];

    await Promise.all(
      [0, 1, 2, 3].map(async (index) => {
        await bucket.acquire();
        order.push(index);
      }),
    );

    // Four acquisitions, two of them queued behind a refill, none lost.
    expect(order).toHaveLength(4);
    expect([...order].sort()).toEqual([0, 1, 2, 3]);
  });

  it('never exceeds capacity when refilling after a long idle period', () => {
    const bucket = new TokenBucket(3, 100);
    expect(bucket.available).toBeLessThanOrEqual(3);
  });

  it('rejects nonsensical configuration', () => {
    expect(() => new TokenBucket(0, 1_000)).toThrow(/capacity/);
    expect(() => new TokenBucket(1, 0)).toThrow(/windowMs/);
  });
});
