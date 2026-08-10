import { z } from 'zod';
import { rsi } from '../indicators';
import type { RuleEvaluatorEntry } from '../rule.types';

export const rsiParamsSchema = z.object({
  period: z.number().int().positive(),
  oversoldThreshold: z.number().min(0).max(100),
  overboughtThreshold: z.number().min(0).max(100),
});

/**
 * Fires at RSI extremes, reading the *reversion* rather than the trend: an
 * overbought reading is bearish. See `docs/algorithms/rsi.md`, and note the
 * caveat there about strong trends parking RSI above 70 for long stretches.
 */
export const rsiEvaluator: RuleEvaluatorEntry = {
  requiresRegularSession: true,
  // RSI runs on 1-minute bars, so it needs period + 1 minutes of history.
  lookbackMinutes: (params) => rsiParamsSchema.parse(params).period + 1,
  evaluate: (context, rawParams) => {
    const params = rsiParamsSchema.parse(rawParams);

    const closes = context.bars.map((bar) => bar.close);
    const value = rsi(closes, params.period);
    if (value === null) return null;

    const overbought = value >= params.overboughtThreshold;
    const oversold = value <= params.oversoldThreshold;
    if (!overbought && !oversold) return null;

    return {
      direction: overbought ? 'bearish' : 'bullish',
      metrics: {
        rsi: value,
        period: params.period,
        overboughtThreshold: params.overboughtThreshold,
        oversoldThreshold: params.oversoldThreshold,
        barCount: closes.length,
      },
    };
  },
};
