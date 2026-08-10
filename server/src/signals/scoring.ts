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
  volume_ratio: 0.5,
  headline_spike: 0.4,
  mention_spike: 0.3,
};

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
 * Combines recent signals into a 0-100 score, 50 being "no opinion".
 *
 * Deliberately simple and deterministic: this is Phase 1's placeholder for the
 * multi-factor model in Phase 3, and being explainable matters more right now
 * than being clever.
 */
export function computeScore(
  signals: readonly ScorableSignal[],
  now: number = Date.now(),
): number | null {
  if (signals.length === 0) return null;

  let raw = 0;
  for (const signal of signals) {
    const age = Math.max(0, now - signal.triggeredAt);
    const decay = 0.5 ** (age / HALF_LIFE_MS);
    raw +=
      RULE_WEIGHTS[signal.ruleType] * DIRECTION_SIGN[signal.direction] * decay;
  }

  // tanh keeps the score bounded without a hard clamp, so a tenth bullish
  // signal still moves the number a little instead of hitting a wall at 100.
  return 50 + 50 * Math.tanh(raw / SATURATION);
}

/** Buckets a score into the label shown in alerts and stored on the ticker. */
export function toBuyRating(score: number): BuyRating {
  if (score < 20) return 'strong_sell';
  if (score < 40) return 'sell';
  if (score <= 60) return 'hold';
  if (score <= 80) return 'buy';
  return 'strong_buy';
}
