/**
 * How many standard deviations a value sits from the mean of a sample.
 *
 * See `docs/algorithms/z-score.md`.
 */
export function zScore(
  value: number,
  sample: readonly number[],
): number | null {
  const stats = meanAndStdDev(sample);
  if (stats === null) return null;
  // A flat sample has no scale to measure against; every deviation would be
  // infinite. Report "unknown" rather than a number the rules would trust.
  if (stats.stdDev === 0) return null;
  return (value - stats.mean) / stats.stdDev;
}

export function meanAndStdDev(
  sample: readonly number[],
): { mean: number; stdDev: number } | null {
  if (sample.length === 0) return null;

  let total = 0;
  for (const value of sample) {
    if (!Number.isFinite(value)) return null;
    total += value;
  }
  const mean = total / sample.length;

  // Population standard deviation: the sample *is* the window we care about,
  // not a draw from a larger population we are trying to estimate.
  const variance =
    sample.reduce((sum, value) => sum + (value - mean) ** 2, 0) / sample.length;

  return { mean, stdDev: Math.sqrt(variance) };
}
