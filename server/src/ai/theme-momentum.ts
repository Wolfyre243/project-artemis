import { zScore } from '@/rules/indicators';

/** One article's contribution to a theme, as read from the database. */
export interface ThemeMention {
  themeSlug: string;
  /** When the article was read. Bucketed by hour to measure a rate. */
  readAt: number;
  symbol: string | null;
  sentiment: number;
}

/** A theme's state over the aggregation window. */
export interface ThemeMomentum {
  themeSlug: string;
  /** Articles carrying the theme in the recent window. */
  articleCount: number;
  distinctSymbols: number;
  symbols: string[];
  meanSentiment: number | null;
  /**
   * Current hourly rate against the trailing baseline, or null when the
   * baseline is too thin or too flat to support a comparison.
   */
  momentumZScore: number | null;
  /**
   * Baseline mentions the comparison rests on.
   *
   * Deliberately the observation count rather than the bucket count: the bucket
   * count is a constant derived from the window sizes and would tell a reader
   * nothing, while "how much history was there actually" is exactly what decides
   * whether a z-score is worth believing.
   */
  sampleSize: number;
}

export interface MomentumOptions {
  /** End of the window being measured. */
  now: number;
  /** How much history the baseline is drawn from. */
  baselineHours: number;
  /** The recent window whose rate is being judged. */
  recentHours: number;
  /** Baseline buckets required before a z-score is trusted. */
  minimumBuckets: number;
}

const HOUR_MS = 60 * 60 * 1_000;

export const DEFAULT_MOMENTUM_OPTIONS: Omit<MomentumOptions, 'now'> = {
  // A week of hourly buckets: long enough that a single busy afternoon does not
  // become the baseline, short enough that last quarter's narrative does not
  // suppress this quarter's.
  baselineHours: 24 * 7,
  recentHours: 24,
  // Fewer than this and the standard deviation is measuring the sample, not the
  // process. 24 is one full day of buckets.
  minimumBuckets: 24,
};

/**
 * Which narratives are accelerating.
 *
 * Rate, not level, is the measurement. Three articles an hour about data centres
 * means nothing if that is the usual rate and a great deal if the usual rate is
 * zero — so each theme is compared against its own history rather than against
 * other themes. That comparison is a z-score over hourly article counts, reusing
 * the same indicator the `mention_spike` rule uses
 * (`server/src/rules/indicators/z-score.ts`).
 *
 * Entirely deterministic and free: no model is called anywhere in this file. The
 * LLM is only asked to *describe* a theme this function has already flagged,
 * which is what keeps trend detection affordable enough to run every 30 minutes.
 *
 * Follows the indicators' null contract: a theme with too little history gets
 * `momentumZScore: null`, not a zero. A brand-new theme is unknown, not normal.
 */
export function computeThemeMomentum(
  mentions: readonly ThemeMention[],
  options: MomentumOptions,
): ThemeMomentum[] {
  const byTheme = new Map<string, ThemeMention[]>();
  for (const mention of mentions) {
    const existing = byTheme.get(mention.themeSlug) ?? [];
    existing.push(mention);
    byTheme.set(mention.themeSlug, existing);
  }

  const recentFrom = options.now - options.recentHours * HOUR_MS;
  const baselineFrom = options.now - options.baselineHours * HOUR_MS;

  return [...byTheme].map(([themeSlug, themeMentions]) => {
    const recent = themeMentions.filter(
      (mention) => mention.readAt >= recentFrom,
    );

    const symbols = [
      ...new Set(
        recent
          .map((mention) => mention.symbol)
          .filter((symbol): symbol is string => symbol !== null),
      ),
    ].sort();

    const sentiments = recent.map((mention) => mention.sentiment);

    // The baseline deliberately excludes the recent window. Including it would
    // put the value being tested inside its own reference distribution, which
    // drags the mean toward the spike and understates it.
    const historic = themeMentions.filter(
      (mention) =>
        mention.readAt >= baselineFrom && mention.readAt < recentFrom,
    );
    const baseline = hourlyCounts(historic, baselineFrom, recentFrom);

    return {
      themeSlug,
      articleCount: recent.length,
      distinctSymbols: symbols.length,
      symbols,
      meanSentiment: mean(sentiments),
      momentumZScore:
        baseline.length >= options.minimumBuckets
          ? zScore(recentRate(recent.length, options.recentHours), baseline)
          : null,
      sampleSize: historic.length,
    };
  });
}

/** Whether a theme has broken out enough to be worth describing. */
export function isEmerging(
  momentum: ThemeMomentum,
  minimumZScore: number,
  minimumSymbols: number,
): boolean {
  return (
    momentum.momentumZScore !== null &&
    momentum.momentumZScore >= minimumZScore &&
    momentum.distinctSymbols >= minimumSymbols
  );
}

/**
 * Articles per hour across the recent window.
 *
 * Compared against per-hour baseline buckets, so both sides have to be a rate.
 * Comparing a 24-hour total against hourly buckets would make every theme look
 * like a breakout.
 */
function recentRate(count: number, hours: number): number {
  return hours <= 0 ? 0 : count / hours;
}

/**
 * One count per hour in the baseline range, including the empty hours.
 *
 * Including zeros is the point. A theme mentioned in three of the last 168 hours
 * has a baseline rate near zero, and dropping the silent hours would compare a
 * spike against the previous spikes and conclude nothing unusual is happening.
 */
function hourlyCounts(
  mentions: readonly ThemeMention[],
  from: number,
  to: number,
): number[] {
  const buckets = Math.max(0, Math.floor((to - from) / HOUR_MS));
  if (buckets === 0) return [];

  const counts = new Array<number>(buckets).fill(0);
  for (const mention of mentions) {
    const index = Math.floor((mention.readAt - from) / HOUR_MS);
    if (index >= 0 && index < buckets) {
      counts[index] = (counts[index] ?? 0) + 1;
    }
  }
  return counts;
}

function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((total, value) => total + value, 0) / values.length;
}
