import { z } from 'zod';
import { averageVolume, volumeRatio } from '../indicators';
import type { RuleContext, RuleEvaluatorEntry } from '../rule.types';

export const volumeRatioParamsSchema = z.object({
  windowMinutes: z.number().positive(),
  ratioThreshold: z.number().positive(),
  /** Size of the bucket being compared against the baseline. */
  bucketMinutes: z.number().positive().default(1),
});

/**
 * Fires when the most recent bucket's volume is `ratioThreshold` times the mean
 * of the preceding buckets. See `docs/algorithms/volume-ratio.md`.
 */
export const volumeRatioEvaluator: RuleEvaluatorEntry = {
  requiresRegularSession: true,
  lookbackMinutes: (params) =>
    volumeRatioParamsSchema.parse(params).windowMinutes,
  evaluate: (context, rawParams) => {
    const params = volumeRatioParamsSchema.parse(rawParams);
    const bucketMs = params.bucketMinutes * 60_000;
    const windowMs = params.windowMinutes * 60_000;

    const buckets = bucketVolumes(context, windowMs, bucketMs);
    const current = buckets[buckets.length - 1];
    // The baseline deliberately excludes the current bucket: including the
    // spike in its own baseline is how this indicator gets neutered.
    const baseline = averageVolume(buckets.slice(0, -1));

    if (current === undefined || baseline === null) return null;

    const ratio = volumeRatio(current, baseline);
    if (ratio === null || ratio < params.ratioThreshold) return null;

    return {
      // Volume says "unusual", not "up" or "down". Direction comes from the
      // price rules; claiming one here would be inventing information.
      direction: 'neutral',
      metrics: {
        volumeRatio: ratio,
        currentVolume: current,
        baselineVolume: baseline,
        bucketMinutes: params.bucketMinutes,
        windowMinutes: params.windowMinutes,
        ratioThreshold: params.ratioThreshold,
      },
    };
  },
};

/** Total volume per fixed-width bucket across the window, oldest first. */
function bucketVolumes(
  context: RuleContext,
  windowMs: number,
  bucketMs: number,
): number[] {
  const bucketCount = Math.max(1, Math.floor(windowMs / bucketMs));
  const buckets = new Array<number>(bucketCount).fill(0);
  const windowStart = context.now - bucketCount * bucketMs;

  for (const trade of context.trades) {
    if (trade.timestamp < windowStart || trade.timestamp > context.now)
      continue;
    const index = Math.min(
      bucketCount - 1,
      Math.floor((trade.timestamp - windowStart) / bucketMs),
    );
    buckets[index] = (buckets[index] ?? 0) + trade.volume;
  }

  return buckets;
}
