import { z } from 'zod';
import type { RuleEvaluatorEntry } from '../rule.types';

export const aiConvictionParamsSchema = z
  .object({
    /** Conviction at or above which the rule reads bullish. */
    bullishThreshold: z.number().min(0).max(100).default(75),
    /** Conviction at or below which it reads bearish. */
    bearishThreshold: z.number().min(0).max(100).default(25),
  })
  .refine((params) => params.bearishThreshold < params.bullishThreshold, {
    message: 'bearishThreshold must be below bullishThreshold',
  });

/**
 * Fires when the AI layer's conviction on a symbol reaches an extreme.
 *
 * This is the one evaluator whose input originates with a model, and the shape is
 * chosen so that fact changes nothing downstream. The AI publishes a single
 * number to Redis (`ai:conviction:{symbol}`); this evaluator applies a threshold
 * to it exactly as `rsi` applies one to RSI. No prose crosses the boundary, so
 * the resulting `signal` row is as structured and auditable as any other — which
 * keeps `docs/PLAN.md` §4.5 satisfied even though the number's provenance is a
 * language model.
 *
 * Returns null when there is no conviction on record, which is the state whenever
 * `AI_ENABLED=false` or the AI has not looked at this symbol. Same convention as
 * every indicator: absent data means no opinion, not a neutral reading.
 *
 * See `docs/algorithms/article-intel.md`.
 */
export const aiConvictionEvaluator: RuleEvaluatorEntry = {
  // Not session-gated: a conviction is a view on the company, not a reading of
  // the tape, and it is just as valid before the open as during the session.
  requiresRegularSession: false,
  // Reads a single current value rather than a window, so it needs no history —
  // the floor in `RuleService.refresh` supplies the minimum anyway.
  lookbackMinutes: (params) => {
    aiConvictionParamsSchema.parse(params);
    return 1;
  },
  evaluate: (context, rawParams) => {
    const params = aiConvictionParamsSchema.parse(rawParams);
    const conviction = context.aiConviction;
    if (conviction === null) return null;

    const direction =
      conviction >= params.bullishThreshold
        ? 'bullish'
        : conviction <= params.bearishThreshold
          ? 'bearish'
          : null;

    if (direction === null) return null;

    return {
      direction,
      metrics: {
        aiConviction: conviction,
        bullishThreshold: params.bullishThreshold,
        bearishThreshold: params.bearishThreshold,
      },
    };
  },
};
