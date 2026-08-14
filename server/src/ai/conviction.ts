import type { Corroboration } from './corroboration';

/**
 * Why a judgment was refused outright, regardless of arithmetic.
 *
 * These are not penalties. A verdict that trips any of them is not a weaker
 * verdict, it is one whose evidence does not support making a call at all, and
 * multiplying a number down to 0.4 would still leave it in the same units as a
 * verdict that simply looked less good.
 */
export type ConvictionBlocker =
  'too_few_sources' | 'contradicted' | 'too_few_citations';

export interface ConvictionFactors {
  modelConfidence: number;
  corroboration: number;
  consistency: number;
  freshness: number;
  citations: number;
  calibration: number;
}

export interface ConvictionResult {
  /** The composite, 0-1. Zero whenever `blockers` is non-empty. */
  conviction: number;
  factors: ConvictionFactors;
  blockers: ConvictionBlocker[];
}

export interface ConvictionInput {
  /** The model's own confidence in its verdict, 0-1. */
  modelConfidence: number;
  corroboration: Corroboration;
  /** Citations that survived validation — resolved to real supplied articles. */
  resolvedCitations: number;
  /** From graded forecasts; 1.0 until there is enough history to say. */
  calibrationFactor: number;
}

export interface ConvictionThresholds {
  minimumIndependentSources: number;
  minimumCitations: number;
  /** Hours after which the freshness factor has halved. */
  halfLifeHours: number;
}

/**
 * How far freshness is allowed to pull a verdict down on its own.
 *
 * Old evidence is weaker evidence, not absent evidence — a well-sourced thesis
 * from two days ago should be discounted, not deleted. Without a floor the
 * exponential eventually dominates every other term.
 */
const MIN_FRESHNESS = 0.5;

/**
 * How sure the system is, as opposed to how sure the model says it is.
 *
 * The model's self-reported confidence is one term of six. The other five are
 * facts about the evidence that the model does not get a vote on: how many
 * independent stories there are, whether they agree, how old the freshest one
 * is, how many of the model's own citations survived being checked against the
 * articles it was actually shown, and how its past forecasts have scored.
 *
 * **This is a policy score, not a probability.** Until enough forecasts have
 * been graded, `calibration` is exactly 1.0 and a conviction of 0.80 means "it
 * cleared the bar we set", not "it is right 80% of the time". Do not label it
 * as accuracy anywhere a reader can see it.
 */
export function computeConviction(
  input: ConvictionInput,
  thresholds: ConvictionThresholds,
): ConvictionResult {
  const { corroboration: evidence } = input;

  const blockers: ConvictionBlocker[] = [];
  if (evidence.independentSources < thresholds.minimumIndependentSources) {
    blockers.push('too_few_sources');
  }
  if (evidence.contradicting > evidence.agreeing) {
    blockers.push('contradicted');
  }
  if (input.resolvedCitations < thresholds.minimumCitations) {
    blockers.push('too_few_citations');
  }

  const factors: ConvictionFactors = {
    modelConfidence: clamp01(input.modelConfidence),
    corroboration: ratio(
      evidence.independentSources,
      thresholds.minimumIndependentSources,
    ),
    // No directional reading at all is not agreement; it is an absence of one,
    // and it earns the same middling factor a bare majority would.
    consistency: clamp01(evidence.agreementRatio ?? 0.6),
    freshness: freshnessFactor(
      evidence.freshestAgeHours,
      thresholds.halfLifeHours,
    ),
    citations: ratio(input.resolvedCitations, thresholds.minimumCitations),
    calibration: Math.max(0, input.calibrationFactor),
  };

  if (blockers.length > 0) return { conviction: 0, factors, blockers };

  const conviction =
    factors.modelConfidence *
    factors.corroboration *
    factors.consistency *
    factors.freshness *
    factors.citations *
    factors.calibration;

  return { conviction: clamp01(conviction), factors, blockers };
}

/**
 * How much a track record is allowed to move a verdict.
 *
 * Below `minimumSamples` this is exactly 1.0 — a hit rate from four forecasts
 * is noise, and letting it scale anything would be dressing noise up as
 * calibration. Above it, the factor is the hit rate against a coin flip,
 * clamped so that a good run cannot inflate conviction much and a bad one
 * cannot zero it out. The clamp is deliberately tighter upward than downward.
 */
export function calibrationFactor(
  samples: number,
  directionalHitRate: number,
  minimumSamples: number,
): number {
  if (samples < minimumSamples || !Number.isFinite(directionalHitRate)) {
    return 1;
  }
  return Math.min(1.15, Math.max(0.6, directionalHitRate / 0.5));
}

function freshnessFactor(
  ageHours: number | null,
  halfLifeHours: number,
): number {
  if (ageHours === null) return MIN_FRESHNESS;
  if (halfLifeHours <= 0) return MIN_FRESHNESS;
  return Math.max(
    MIN_FRESHNESS,
    0.5 ** (Math.max(0, ageHours) / halfLifeHours),
  );
}

/** `have / needed`, capped at 1 — exceeding the bar is not extra credit. */
function ratio(have: number, needed: number): number {
  if (needed <= 0) return 1;
  return Math.min(1, Math.max(0, have) / needed);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
