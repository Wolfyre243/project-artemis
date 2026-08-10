import { z } from 'zod';
import { percentMoveOverWindow } from '../indicators';
import type { RuleEvaluatorEntry } from '../rule.types';

export const pctMoveParamsSchema = z.object({
  windowMinutes: z.number().positive(),
  thresholdPercent: z.number().positive(),
});

/**
 * Fires when price has moved at least `thresholdPercent` across the window.
 * See `docs/algorithms/pct-move.md`.
 */
export const pctMoveEvaluator: RuleEvaluatorEntry = {
  requiresRegularSession: true,
  lookbackMinutes: (params) => pctMoveParamsSchema.parse(params).windowMinutes,
  evaluate: (context, rawParams) => {
    const params = pctMoveParamsSchema.parse(rawParams);
    const windowMs = params.windowMinutes * 60_000;

    const prices = context.trades
      .filter((trade) => trade.timestamp >= context.now - windowMs)
      .map((trade) => trade.price);

    // One print is not a move: percentMoveOverWindow would return 0, which is
    // correct but uninformative, so require at least two.
    if (prices.length < 2) return null;

    const percentMove = percentMoveOverWindow(prices);
    if (percentMove === null) return null;
    if (Math.abs(percentMove) < params.thresholdPercent) return null;

    return {
      direction: percentMove > 0 ? 'bullish' : 'bearish',
      metrics: {
        percentMove,
        windowMinutes: params.windowMinutes,
        thresholdPercent: params.thresholdPercent,
        firstPrice: prices[0] ?? null,
        lastPrice: prices[prices.length - 1] ?? null,
        tradeCount: prices.length,
      },
    };
  },
};
