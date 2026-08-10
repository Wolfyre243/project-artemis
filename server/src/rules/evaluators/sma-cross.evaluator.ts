import { z } from 'zod';
import { ema, sma } from '../indicators';
import type { RuleEvaluatorEntry } from '../rule.types';

export const smaCrossParamsSchema = z
  .object({
    fastPeriod: z.number().int().positive(),
    slowPeriod: z.number().int().positive(),
    /** Use an EMA for both legs instead of an SMA. */
    useEma: z.boolean().default(false),
  })
  .refine((params) => params.fastPeriod < params.slowPeriod, {
    message: 'fastPeriod must be shorter than slowPeriod',
  });

/**
 * Fires on the bar where the fast average crosses the slow one — not on every
 * bar where fast happens to sit above slow, which would re-fire for the whole
 * duration of a trend. See `docs/algorithms/sma.md`.
 */
export const smaCrossEvaluator: RuleEvaluatorEntry = {
  requiresRegularSession: true,
  lookbackMinutes: (params) =>
    smaCrossParamsSchema.parse(params).slowPeriod + 1,
  evaluate: (context, rawParams) => {
    const params = smaCrossParamsSchema.parse(rawParams);
    const closes = context.bars.map((bar) => bar.close);

    // Two readings are needed: the crossing is a change of sign between the
    // previous bar and this one.
    const previousCloses = closes.slice(0, -1);
    const average = params.useEma ? ema : sma;

    const fast = average(closes, params.fastPeriod);
    const slow = average(closes, params.slowPeriod);
    const previousFast = average(previousCloses, params.fastPeriod);
    const previousSlow = average(previousCloses, params.slowPeriod);

    if (
      fast === null ||
      slow === null ||
      previousFast === null ||
      previousSlow === null
    ) {
      return null;
    }

    const crossedUp = previousFast <= previousSlow && fast > slow;
    const crossedDown = previousFast >= previousSlow && fast < slow;
    if (!crossedUp && !crossedDown) return null;

    return {
      direction: crossedUp ? 'bullish' : 'bearish',
      metrics: {
        fast,
        slow,
        previousFast,
        previousSlow,
        fastPeriod: params.fastPeriod,
        slowPeriod: params.slowPeriod,
        averageType: params.useEma ? 'ema' : 'sma',
      },
    };
  },
};
