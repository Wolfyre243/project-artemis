/**
 * Relative Strength Index using Wilder's smoothing.
 *
 * `closes` is oldest-first and must hold at least `period + 1` entries, since
 * RSI is computed from *changes* between closes.
 *
 * See `docs/algorithms/rsi.md`.
 */
export function rsi(closes: readonly number[], period = 14): number | null {
  if (period <= 0 || closes.length < period + 1) return null;

  let gainTotal = 0;
  let lossTotal = 0;

  // Seed: a simple average of the first `period` changes.
  for (let index = 1; index <= period; index += 1) {
    const change = difference(closes, index);
    if (change === null) return null;
    if (change > 0) gainTotal += change;
    else lossTotal -= change;
  }

  let averageGain = gainTotal / period;
  let averageLoss = lossTotal / period;

  // Wilder smoothing for the remainder: a running average with weight 1/period
  // on the new value. Cheaper than recomputing, and — importantly — it makes RSI
  // path-dependent, so two windows with the same endpoints can differ.
  for (let index = period + 1; index < closes.length; index += 1) {
    const change = difference(closes, index);
    if (change === null) return null;
    averageGain = (averageGain * (period - 1) + Math.max(change, 0)) / period;
    averageLoss = (averageLoss * (period - 1) + Math.max(-change, 0)) / period;
  }

  // No down-moves at all: RS is infinite, RSI saturates at 100.
  if (averageLoss === 0) return averageGain === 0 ? 50 : 100;

  const relativeStrength = averageGain / averageLoss;
  return 100 - 100 / (1 + relativeStrength);
}

function difference(closes: readonly number[], index: number): number | null {
  const current = closes[index];
  const previous = closes[index - 1];
  if (current === undefined || previous === undefined) return null;
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  return current - previous;
}
