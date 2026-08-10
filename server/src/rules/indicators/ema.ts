import { sma } from './sma';

/**
 * Exponential moving average, seeded with the SMA of the first `period` values
 * (the conventional seeding, and what charting packages use).
 *
 * See `docs/algorithms/ema.md`.
 */
export function ema(values: readonly number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;

  const seed = sma(values.slice(0, period), period);
  if (seed === null) return null;

  const smoothing = 2 / (period + 1);
  let current = seed;

  for (let index = period; index < values.length; index += 1) {
    const value = values[index];
    if (value === undefined || !Number.isFinite(value)) return null;
    current = value * smoothing + current * (1 - smoothing);
  }

  return current;
}
