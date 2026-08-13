import { Inject, Injectable, Logger } from '@nestjs/common';
import { AiConfigProvider } from '@/config/ai.config';
import { REDIS_CLIENT_TOKEN, type RedisClient } from '@/redis/redis.module';

/** Thrown instead of spending tokens the day's budget cannot cover. */
export class AiBudgetExhaustedError extends Error {
  constructor(used: number, budget: number) {
    super(`AI daily token budget exhausted (${used}/${budget})`);
    this.name = 'AiBudgetExhaustedError';
  }
}

/** Two days, so the counter survives a timezone-agnostic rollover. */
const KEY_TTL_SECONDS = 2 * 24 * 60 * 60;

/**
 * The hard ceiling on what the AI layer may spend in a day.
 *
 * Modelled on the FMP daily request budget (`market-data/fmp.adapter.ts`) and
 * for the same reason: the counter lives in Redis rather than in memory because
 * a restart loop is exactly when a budget is most easily burned, and an
 * in-process number resets with the process.
 *
 * The check is a reservation made *before* the call, using an estimate, and then
 * reconciled with the real usage afterwards. Estimating first is what makes the
 * ceiling a ceiling: reconciling only afterwards would let a single very large
 * call overshoot by its entire size.
 */
@Injectable()
export class AiBudgetService {
  private readonly logger = new Logger(AiBudgetService.name);

  constructor(
    @Inject(REDIS_CLIENT_TOKEN) private readonly redis: RedisClient,
    private readonly config: AiConfigProvider,
  ) {}

  /**
   * Claims `estimatedTokens` against today's budget.
   *
   * @throws AiBudgetExhaustedError when the claim would exceed the budget. The
   * over-claim is *not* rolled back: refunding it would open a window in which
   * two callers each see room for the last tokens.
   */
  async reserve(estimatedTokens: number): Promise<void> {
    const key = budgetKey();
    const used = await this.redis.incrby(key, Math.max(1, estimatedTokens));
    if (used === estimatedTokens) await this.redis.expire(key, KEY_TTL_SECONDS);

    if (used > this.config.dailyTokenBudget) {
      throw new AiBudgetExhaustedError(used, this.config.dailyTokenBudget);
    }
  }

  /**
   * Corrects the day's counter once the real token count is known.
   *
   * A negative delta is expected and fine — estimates run high on purpose — and
   * `INCRBY` handles it. The counter is never allowed below zero, because a
   * wildly low actual would otherwise hand back budget the day never had.
   */
  async settle(estimatedTokens: number, actualTokens: number): Promise<void> {
    const delta = actualTokens - estimatedTokens;
    if (delta === 0) return;

    const key = budgetKey();
    const used = await this.redis.incrby(key, delta);
    if (used < 0) await this.redis.set(key, 0, 'EX', KEY_TTL_SECONDS);
  }

  /** Tokens claimed so far today, for logging and the digests. */
  async used(): Promise<number> {
    const raw = await this.redis.get(budgetKey());
    return raw === null ? 0 : Number(raw);
  }

  /**
   * Runs `call` inside a reservation, settling with whatever it reports.
   *
   * Every LLM call in the AI layer goes through here, so there is exactly one
   * place where "did we pay for this" is decided.
   */
  async spend<T>(
    label: string,
    estimatedTokens: number,
    call: () => Promise<{ result: T; tokens: number }>,
  ): Promise<T> {
    await this.reserve(estimatedTokens);

    try {
      const { result, tokens } = await call();
      await this.settle(estimatedTokens, tokens);
      this.logger.debug(`${label}: ${tokens} tokens`);
      return result;
    } catch (error) {
      // The reservation stands. A failed call still consumed provider capacity
      // in most failure modes, and treating failures as free is how a retry
      // loop empties a budget it was never allowed to touch.
      throw error as Error;
    }
  }
}

/** `budget:openai:tokens:YYYY-MM-DD` in UTC, mirroring `budget:fmp:*`. */
function budgetKey(): string {
  return `budget:openai:tokens:${new Date().toISOString().slice(0, 10)}`;
}
