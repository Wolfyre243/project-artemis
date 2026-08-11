import { z } from 'zod';
import { bucketBarVolumes, relativeVolume } from '../indicators';
import type { RuleEvaluatorEntry } from '../rule.types';

export const relativeVolumeParamsSchema = z.object({
  /** Width of the window being measured, and of every comparison window. */
  windowMinutes: z.number().positive(),
  /** How many prior windows must exist before the reading is trusted. */
  minimumSamples: z.number().int().positive().default(6),
  rvolThreshold: z.number().positive(),
});

/**
 * Fires when the current window's volume is `rvolThreshold` times the median
 * of the comparable windows in the available bar history.
 *
 * This is the discovery-native volume rule: a candidate admitted on a screener
 * move is only worth alerting on if the market is actually behind it, and RVOL
 * is the standard way day traders ask that. See
 * `docs/algorithms/relative-volume.md`.
 */
export const relativeVolumeEvaluator: RuleEvaluatorEntry = {
  requiresRegularSession: true,
  lookbackMinutes: (params) => {
    const parsed = relativeVolumeParamsSchema.parse(params);
    // Enough history for the window itself plus every window it is compared
    // against, or the indicator can never reach its minimum sample count.
    return parsed.windowMinutes * (parsed.minimumSamples + 1);
  },
  evaluate: (context, rawParams) => {
    const params = relativeVolumeParamsSchema.parse(rawParams);
    const windowMs = params.windowMinutes * 60_000;

    // Bars rather than the raw trade window: bar history is bounded by count
    // rather than by age, so it reaches back far enough to have a baseline.
    const windows = bucketBarVolumes(context.bars, windowMs);
    const rvol = relativeVolume(windows, params.minimumSamples);

    if (rvol === null || rvol < params.rvolThreshold) return null;

    const current = windows[windows.length - 1];

    return {
      // Volume says "unusual", not "up" or "down". Direction belongs to the
      // price rules; claiming one here would be inventing information.
      direction: 'neutral',
      metrics: {
        relativeVolume: rvol,
        currentVolume: current?.volume ?? 0,
        windowMinutes: params.windowMinutes,
        sampleWindows: windows.length - 1,
        rvolThreshold: params.rvolThreshold,
      },
    };
  },
};
