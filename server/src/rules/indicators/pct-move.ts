/**
 * Percentage change between two prices.
 *
 * See `docs/algorithms/pct-move.md`.
 */
export function percentChange(from: number, to: number): number | null {
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  // A zero or negative base makes the ratio meaningless rather than infinite.
  if (from <= 0) return null;
  return ((to - from) / from) * 100;
}

/**
 * Percentage move across an ordered price series (oldest first) — the "% move
 * over N minutes" rule input. The caller is responsible for having already
 * trimmed the series to the window of interest.
 */
export function percentMoveOverWindow(
  prices: readonly number[],
): number | null {
  const first = prices[0];
  const last = prices[prices.length - 1];
  if (first === undefined || last === undefined) return null;
  return percentChange(first, last);
}
