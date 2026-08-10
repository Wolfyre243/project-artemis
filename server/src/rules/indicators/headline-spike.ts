/**
 * News-flow indicators.
 *
 * See `docs/algorithms/headline-spike.md`.
 */

/** Headlines published within `windowMs` of `now` (inclusive of both edges). */
export function countWithin(
  timestamps: readonly number[],
  windowMs: number,
  now: number,
): number {
  if (windowMs <= 0) return 0;
  const cutoff = now - windowMs;
  return timestamps.filter(
    (timestamp) => timestamp >= cutoff && timestamp <= now,
  ).length;
}

/** Mean sentiment of the scores present; null when none of them carry one. */
export function averageSentiment(
  scores: readonly (number | null)[],
): number | null {
  const present = scores.filter(
    (score): score is number => score !== null && Number.isFinite(score),
  );
  if (present.length === 0) return null;
  return present.reduce((total, score) => total + score, 0) / present.length;
}
