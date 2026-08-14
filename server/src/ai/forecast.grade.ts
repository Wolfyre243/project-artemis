import type { SignalDirection } from '@artemis/shared';
import { isTradingDay } from '@/market/market-clock';

export interface Grade {
  realizedPercent: number;
  /** Whether the direction was right, regardless of the size of the move. */
  directionalHit: boolean;
}

/**
 * How small a move counts as "did not move".
 *
 * Without a dead band a neutral call is unfalsifiable — every price differs
 * from every other price by something — and a bullish call scores a hit on a
 * two-basis-point drift that had nothing to do with the thesis.
 */
const FLAT_THRESHOLD_PERCENT = 0.25;

/**
 * Scores a forecast against what the price actually did.
 *
 * Directional only. Grading magnitude would need a tolerance nobody has a
 * principled value for, and the number the calibration factor consumes is a
 * hit rate — "was the direction right" is the question that has an answer.
 *
 * @returns null when the base price cannot support a percentage, rather than a
 * divide-by-zero dressed up as a result.
 */
export function gradeForecast(
  basePrice: number,
  resolvedPrice: number,
  stance: SignalDirection,
): Grade | null {
  if (!Number.isFinite(basePrice) || basePrice <= 0) return null;
  if (!Number.isFinite(resolvedPrice) || resolvedPrice <= 0) return null;

  const realizedPercent = ((resolvedPrice - basePrice) / basePrice) * 100;
  const flat = Math.abs(realizedPercent) < FLAT_THRESHOLD_PERCENT;

  const directionalHit = flat
    ? stance === 'neutral'
    : stance === 'bullish'
      ? realizedPercent > 0
      : stance === 'bearish'
        ? realizedPercent < 0
        : false;

  return { realizedPercent, directionalHit };
}

/**
 * The instant a forecast made at `madeAt` becomes due.
 *
 * Counted in trading days, not calendar days: a 1-day forecast made on a
 * Friday is due on Monday, and grading it on Saturday would score it against a
 * stale quote. Weekends and market holidays are skipped via the same calendar
 * the session clock uses.
 */
export function resolutionDue(madeAt: Date, horizonDays: number): Date {
  const due = new Date(madeAt.getTime());
  let remaining = Math.max(1, Math.floor(horizonDays));

  while (remaining > 0) {
    due.setUTCDate(due.getUTCDate() + 1);
    if (isTradingDay(due)) remaining -= 1;
  }

  return due;
}

/**
 * Directional hit rate over graded forecasts.
 *
 * @returns null when nothing has been graded — an empty sample has no rate,
 * and returning 0 would read as "never right".
 */
export function hitRate(
  results: readonly { directionalHit: boolean | null }[],
): number | null {
  const graded = results.filter(
    (row): row is { directionalHit: boolean } => row.directionalHit !== null,
  );
  if (graded.length === 0) return null;

  const hits = graded.filter((row) => row.directionalHit).length;
  return hits / graded.length;
}
