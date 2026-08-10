/**
 * Simple moving average of the most recent `period` values.
 *
 * Returns null rather than a partial average when there is not enough history —
 * a 20-period SMA computed from 3 points is not a 20-period SMA, and silently
 * returning one would make a rule fire on essentially no evidence.
 *
 * See `docs/algorithms/sma.md`.
 */
export function sma(values: readonly number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;

  const window = values.slice(values.length - period);
  let total = 0;
  for (const value of window) {
    if (!Number.isFinite(value)) return null;
    total += value;
  }
  return total / period;
}
