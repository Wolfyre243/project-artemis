import type { ScreenerCandidate } from '@artemis/shared';
import type { SectorStats } from './sector-stats';

/**
 * The gates a screener candidate must clear before Artemis spends a slot and a
 * request budget on it — pure, so every threshold is testable in isolation.
 *
 * Order matters only for the quality of the rejection reason: the cheap
 * structural checks run first so a penny stock is rejected as illiquid rather
 * than as unremarkable.
 */

export type RejectionReason =
  | 'price_floor'
  | 'volume_floor'
  | 'market_cap_floor'
  | 'exchange'
  | 'no_move_data'
  | 'move_too_small'
  | 'already_tracked';

export interface FilterThresholds {
  minPrice: number;
  minAvgVolume: number;
  minMarketCap: number;
  sectorRelativeMultiplier: number;
  /** Used when the sector has no trustworthy median to compare against. */
  absoluteMoveThreshold: number;
}

export interface FilterContext {
  thresholds: FilterThresholds;
  /** Stats for this candidate's own sector, or null when unavailable. */
  sectorStats: SectorStats | null;
  /**
   * Stats across the entire scan, ignoring sector. Used when the candidate's
   * sector sample was too small to have a median — which is common, because
   * classification is rationed by the profile-lookup budget.
   */
  marketStats?: SectorStats | null;
  /** Symbols already in the `ticker` table. */
  tracked: ReadonlySet<string>;
}

export type FilterVerdict =
  | { admitted: true; sectorRelativeScore: number | null }
  | { admitted: false; reason: RejectionReason };

/**
 * Venues whose listings are worth ingesting.
 *
 * This is the single most effective filter in the set: roughly 60% of the US
 * symbol universe is OTC, where a "50% move" is routinely two trades and a wide
 * spread. Accepts both MIC codes and the short names FMP and Alpaca return.
 */
export const MAJOR_EXCHANGES = new Set([
  // MIC codes, as used in the generated ticker universe file.
  'XNAS',
  'XNYS',
  'XASE',
  'ARCX',
  'BATS',
  'IEXG',
  // Short names, as returned by the screener providers.
  'NASDAQ',
  'NYSE',
  'AMEX',
  'NYSEARCA',
  'NYSEAMERICAN',
  'BATS',
  'CBOE',
]);

/**
 * Decides whether one candidate is admitted.
 *
 * A missing value is never treated as a pass. If the provider did not report a
 * market cap, the candidate fails the market-cap floor rather than skipping it
 * — the whole point of the floors is to exclude the illiquid tail, and "we
 * don't know" is where that tail lives.
 *
 * The exception is average volume, which the movers endpoints genuinely never
 * carry; there, today's volume stands in when present.
 */
export function evaluateCandidate(
  candidate: ScreenerCandidate,
  context: FilterContext,
): FilterVerdict {
  const { thresholds, sectorStats, marketStats, tracked } = context;

  const structural = structuralRejection(candidate, thresholds, tracked);
  if (structural) return { admitted: false, reason: structural };

  const volume = candidate.avgVolume ?? candidate.volume;
  if (volume === null || volume < thresholds.minAvgVolume) {
    return { admitted: false, reason: 'volume_floor' };
  }

  if (
    candidate.marketCap === null ||
    candidate.marketCap < thresholds.minMarketCap
  ) {
    return { admitted: false, reason: 'market_cap_floor' };
  }

  if (candidate.percentChange === null) {
    return { admitted: false, reason: 'no_move_data' };
  }

  const move = excessMove(
    candidate.percentChange,
    sectorStats?.averagePercentChange ?? null,
  );

  // Three levels of baseline, best first. The symbol's own sector is the most
  // meaningful comparison; the whole scan is a weaker but still real one ("is
  // this unusual even among today's movers?"); an absolute percentage is the
  // last resort, used only when neither sample was large enough to trust.
  const median = usableMedian(sectorStats) ?? usableMedian(marketStats) ?? null;

  const required =
    median !== null
      ? median * thresholds.sectorRelativeMultiplier
      : thresholds.absoluteMoveThreshold;

  if (move < required) {
    return { admitted: false, reason: 'move_too_small' };
  }

  return {
    admitted: true,
    sectorRelativeScore: sectorRelativeScore(move, median),
  };
}

/**
 * The gates that need no provider lookup: whether we already track it, where
 * it lists, and what it costs.
 *
 * Split out because classification is expensive — FMP's profile endpoint takes
 * exactly one symbol per request against a 250-call daily budget, so a scan of
 * 140 movers cannot afford to look all of them up. Running these first cuts
 * the list to the handful worth spending a request on, and it costs nothing:
 * a $0.40 stock is rejected either way, classified or not.
 *
 * @returns the rejection reason, or null when the candidate survives.
 */
export function structuralRejection(
  candidate: ScreenerCandidate,
  thresholds: FilterThresholds,
  tracked: ReadonlySet<string>,
): RejectionReason | null {
  if (tracked.has(candidate.symbol)) return 'already_tracked';

  if (candidate.exchange && !isMajorExchange(candidate.exchange)) {
    return 'exchange';
  }

  if (candidate.price === null || candidate.price < thresholds.minPrice) {
    return 'price_floor';
  }

  return null;
}

/** A median worth dividing by: present, positive, and from a real sample. */
function usableMedian(stats: SectorStats | null | undefined): number | null {
  const median = stats?.medianAbsPercentChange ?? null;
  return median !== null && median > 0 ? median : null;
}

/**
 * How far a symbol moved *of its own accord*, with its sector's drift removed.
 *
 * On a day when technology is up 5% market-wide, a tech stock up 6% has done
 * almost nothing individually — it moved 1% more than its sector did, and the
 * rest is beta. Judging it on the raw 6% would fill the universe with whichever
 * sector happened to rally, which is the exact failure the sector table exists
 * to prevent.
 *
 * Falls back to the raw absolute move when the sector's drift is unknown,
 * rather than assuming it is zero.
 */
export function excessMove(
  percentChange: number,
  sectorAveragePercentChange: number | null,
): number {
  if (sectorAveragePercentChange === null) return Math.abs(percentChange);
  return Math.abs(percentChange - sectorAveragePercentChange);
}

/**
 * How far a move stands out from its sector, mapped onto the same 0-100 scale
 * as `ticker.score` so the two can be compared and ranked together.
 *
 * 50 is "exactly the sector median". The curve saturates rather than clipping,
 * so a symbol moving ten times its sector's median still ranks above one moving
 * five times, instead of both pinning to 100.
 */
export function sectorRelativeScore(
  absMove: number,
  sectorMedianAbsMove: number | null,
): number | null {
  if (sectorMedianAbsMove === null || sectorMedianAbsMove <= 0) return null;

  const ratio = absMove / sectorMedianAbsMove;
  return 50 + 50 * Math.tanh((ratio - 1) / 2);
}

function isMajorExchange(exchange: string): boolean {
  return MAJOR_EXCHANGES.has(exchange.trim().toUpperCase());
}
