import { z } from 'zod';
import type { RuleEvaluatorEntry } from '../rule.types';

export const mentionSpikeParamsSchema = z.object({
  windowMinutes: z.number().positive(),
  mentionThreshold: z.number().int().positive(),
});

/**
 * Fires when a symbol is named unusually often in broad-market news. The count
 * itself is maintained by the news pipeline in Redis (`mentions:{symbol}`) and
 * handed to the evaluator on the context.
 *
 * See `docs/algorithms/z-score.md` for where this is heading — a raw threshold
 * is the crude version of the cross-sectional ranking Phase 3 needs.
 */
export const mentionSpikeEvaluator: RuleEvaluatorEntry = {
  requiresRegularSession: false,
  lookbackMinutes: (params) =>
    mentionSpikeParamsSchema.parse(params).windowMinutes,
  evaluate: (context, rawParams) => {
    const params = mentionSpikeParamsSchema.parse(rawParams);
    if (context.mentionCount < params.mentionThreshold) return null;

    return {
      direction: 'neutral',
      metrics: {
        mentionCount: context.mentionCount,
        mentionThreshold: params.mentionThreshold,
        windowMinutes: params.windowMinutes,
      },
    };
  },
};
