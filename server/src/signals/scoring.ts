import type { SignalDirection } from '@artemis/shared';
import type { ruleTypeEnum } from '@/db/schema';

type RuleType = (typeof ruleTypeEnum.enumValues)[number];

/** A signal reduced to what scoring needs. */
export interface ScorableSignal {
  ruleType: RuleType;
  direction: SignalDirection;
  triggeredAt: number;
}

export type BuyRating = 'strong_sell' | 'sell' | 'hold' | 'buy' | 'strong_buy';

/**
 * How much each rule type contributes. Price-derived rules outweigh news-flow
 * rules because they measure the market's own reaction rather than commentary
 * about it. These are judgement calls, not fitted parameters — see
 * `docs/algorithms/scoring.md`.
 */
const RULE_WEIGHTS: Record<RuleType, number> = {
  pct_move: 1.0,
  rsi: 0.8,
  sma_cross: 0.8,
  news_sentiment: 0.6,
  // Slightly above `volume_ratio`: RVOL measures the whole session against a
  // median rather than one bucket against its neighbours, so it is the harder
  // of the two to trip by accident.
  relative_volume: 0.6,
  volume_ratio: 0.5,
  headline_spike: 0.4,
  mention_spike: 0.3,
  // Lowest of the lot, deliberately. This is the only rule whose input
  // originates with a language model, and the deterministic score is what the
  // alert gate and the decision engine read — so an AI conviction may nudge the
  // number but must never be able to carry it on its own.
  ai_conviction: 0.3,
};

/**
 * Which rules measure price action, and are therefore the ones worth reading
 * in the context of a sector. A headline count means the same thing in
 * utilities as in biotech; a 4% move does not.
 */
const PRICE_DERIVED: ReadonlySet<RuleType> = new Set<RuleType>([
  'pct_move',
  'rsi',
  'sma_cross',
  'volume_ratio',
  'relative_volume',
]);

const DIRECTION_SIGN: Record<SignalDirection, number> = {
  bullish: 1,
  bearish: -1,
  neutral: 0,
};

/** Evidence loses half its weight every six hours. */
export const HALF_LIFE_MS = 6 * 60 * 60 * 1_000;

/** Raw score at which the output saturates near the extremes. */
const SATURATION = 3;

/**
 * How much a price-derived rule's weight may be scaled by sector context.
 *
 * Bounded on both sides on purpose. Without a floor, a symbol in a violent
 * sector would have its genuine moves scored to nothing; without a ceiling, a
 * near-zero sector median would send the multiplier to infinity and every
 * utility that twitched would read as a screaming buy.
 */
const SECTOR_WEIGHT_FLOOR = 0.5;
const SECTOR_WEIGHT_CEILING = 2.0;

/**
 * Sector context for scoring. Optional throughout: a symbol with no
 * classification, or a sector with too small a sample to have a median, is
 * scored exactly as it was before this existed.
 */
export interface ScoringContext {
  /** Median |percent change| across the symbol's sector. */
  sectorMedianAbsMove: number | null;
  /** This symbol's own |percent change| over the same period. */
  symbolAbsMove: number | null;
}

/**
 * Combines recent signals into a 0-100 score, 50 being "no opinion".
 *
 * Deliberately simple and deterministic: this is Phase 1's placeholder for the
 * multi-factor model in Phase 3, and being explainable matters more right now
 * than being clever.
 *
 * When `context` is supplied, price-derived rules are weighted by how far the
 * symbol moved relative to its own sector. This is what stops the score from
 * being a de facto ranking of which industry is most volatile: a 4% move in
 * utilities is extraordinary and a 4% move in biotech is a Tuesday, and before
 * this they scored identically.
 */
export function computeScore(
  signals: readonly ScorableSignal[],
  now: number = Date.now(),
  context?: ScoringContext,
): number | null {
  if (signals.length === 0) return null;

  const sectorWeight = sectorWeightFrom(context);

  let raw = 0;
  for (const signal of signals) {
    const age = Math.max(0, now - signal.triggeredAt);
    const decay = 0.5 ** (age / HALF_LIFE_MS);
    const weight =
      RULE_WEIGHTS[signal.ruleType] *
      (PRICE_DERIVED.has(signal.ruleType) ? sectorWeight : 1);

    raw += weight * DIRECTION_SIGN[signal.direction] * decay;
  }

  // tanh keeps the score bounded without a hard clamp, so a tenth bullish
  // signal still moves the number a little instead of hitting a wall at 100.
  return 50 + 50 * Math.tanh(raw / SATURATION);
}

/**
 * The multiplier applied to price-derived weights.
 *
 * Returns exactly 1 whenever the context is missing or unusable, so the
 * uncontextualised path is bit-for-bit the old behaviour rather than an
 * approximation of it.
 */
export function sectorWeightFrom(context?: ScoringContext): number {
  if (!context) return 1;

  const { sectorMedianAbsMove, symbolAbsMove } = context;
  if (
    sectorMedianAbsMove === null ||
    symbolAbsMove === null ||
    sectorMedianAbsMove <= 0
  ) {
    return 1;
  }

  const ratio = symbolAbsMove / sectorMedianAbsMove;
  return Math.min(SECTOR_WEIGHT_CEILING, Math.max(SECTOR_WEIGHT_FLOOR, ratio));
}

/** Buckets a score into the label shown in alerts and stored on the ticker. */
export function toBuyRating(score: number): BuyRating {
  if (score < 20) return 'strong_sell';
  if (score < 40) return 'sell';
  if (score <= 60) return 'hold';
  if (score <= 80) return 'buy';
  return 'strong_buy';
}
