import type { SignalDirection } from '@artemis/shared';

/** Why a ticker is worth spending a re-rating call on. */
export type RerateTrigger =
  'score_divergence' | 'material_catalyst' | 'direction_flip';

/** Catalysts that change what a company is worth, rather than how it trades. */
const MATERIAL_CATALYSTS: ReadonlySet<string> = new Set([
  'earnings',
  'guidance',
  'mna',
  'regulatory',
  'legal',
]);

/** Everything the decision needs, as plain data. */
export interface RerateCandidate {
  symbol: string;
  /** The deterministic score, owned by `SignalService.rescore`. */
  score: number | null;
  /** The AI's own last reading. Null when it has never rated this symbol. */
  aiScore: number | null;
  aiRating: string | null;
  /** Catalysts read from articles about this symbol since the last rating. */
  recentCatalysts: readonly { catalyst: string; confidence: number }[];
  /** Signal directions in the last hour, newest first. */
  recentDirections: readonly SignalDirection[];
}

export interface RerateThresholds {
  /** Score points of divergence that count as drastic. */
  scoreDelta: number;
  /** Confidence a catalyst must carry to be worth acting on. */
  minimumCatalystConfidence: number;
}

/**
 * Whether a ticker's AI rating should be revisited, and why.
 *
 * The decision to spend a model call is deterministic even though the rating is
 * not. That ordering is the whole cost story of this feature: re-rating every
 * tracked symbol on a timer would be hundreds of calls an hour, while re-rating
 * only on divergence, a material catalyst or a contradiction is a handful.
 *
 * Returns `undefined` for "nothing has changed", following the same convention
 * as `structuralRejection` in the discovery filter and the indicators' null
 * contract: no opinion is a valid and common answer.
 */
export function rerateTrigger(
  candidate: RerateCandidate,
  thresholds: RerateThresholds,
): RerateTrigger | undefined {
  // A material catalyst outranks the others: an earnings miss is a reason to
  // re-read the company regardless of what the scores currently say.
  const material = candidate.recentCatalysts.some(
    (entry) =>
      MATERIAL_CATALYSTS.has(entry.catalyst) &&
      entry.confidence >= thresholds.minimumCatalystConfidence,
  );
  if (material) return 'material_catalyst';

  if (
    candidate.score !== null &&
    candidate.aiScore !== null &&
    Math.abs(candidate.score - candidate.aiScore) >= thresholds.scoreDelta
  ) {
    return 'score_divergence';
  }

  if (isContradicted(candidate)) return 'direction_flip';

  return undefined;
}

/**
 * A bullish AI rating while the recent signals lean bearish.
 *
 * This is the case a divergence check alone misses: `score` decays toward 50 as
 * evidence ages, so a symbol the rules turned against can sit inside the
 * divergence band while every recent signal disagrees with the stored rating.
 * Requires a majority rather than a single signal, because one contrary print is
 * noise.
 */
function isContradicted(candidate: RerateCandidate): boolean {
  if (candidate.aiRating !== 'buy' && candidate.aiRating !== 'strong_buy') {
    return false;
  }

  const directional = candidate.recentDirections.filter(
    (direction) => direction !== 'neutral',
  );
  if (directional.length === 0) return false;

  const bearish = directional.filter(
    (direction) => direction === 'bearish',
  ).length;
  return bearish > directional.length / 2;
}

/** How the trigger reads in a Telegram message. */
export const TRIGGER_LABEL: Record<RerateTrigger, string> = {
  score_divergence: 'rule score diverged from the AI rating',
  material_catalyst: 'a material catalyst was reported',
  direction_flip: 'recent signals contradict the AI rating',
};
