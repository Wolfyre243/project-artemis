import type { ruleTypeEnum } from '@/db/schema';
import { aiConvictionEvaluator } from './evaluators/ai-conviction.evaluator';
import { headlineSpikeEvaluator } from './evaluators/headline-spike.evaluator';
import { mentionSpikeEvaluator } from './evaluators/mention-spike.evaluator';
import { newsSentimentEvaluator } from './evaluators/news-sentiment.evaluator';
import { pctMoveEvaluator } from './evaluators/pct-move.evaluator';
import { relativeVolumeEvaluator } from './evaluators/relative-volume.evaluator';
import { rsiEvaluator } from './evaluators/rsi.evaluator';
import { smaCrossEvaluator } from './evaluators/sma-cross.evaluator';
import { volumeRatioEvaluator } from './evaluators/volume-ratio.evaluator';
import type { RuleEvaluatorEntry } from './rule.types';

export type RuleType = (typeof ruleTypeEnum.enumValues)[number];

/**
 * The one place a `rule.type` value becomes code.
 *
 * Typed as a total `Record`, so adding a value to the `rule_type` enum without
 * writing its evaluator is a compile error rather than a runtime surprise the
 * first time such a row is seeded.
 */
export const RULE_EVALUATORS: Record<RuleType, RuleEvaluatorEntry> = {
  pct_move: pctMoveEvaluator,
  volume_ratio: volumeRatioEvaluator,
  relative_volume: relativeVolumeEvaluator,
  rsi: rsiEvaluator,
  sma_cross: smaCrossEvaluator,
  headline_spike: headlineSpikeEvaluator,
  news_sentiment: newsSentimentEvaluator,
  mention_spike: mentionSpikeEvaluator,
  ai_conviction: aiConvictionEvaluator,
};

export function evaluatorFor(type: RuleType): RuleEvaluatorEntry {
  return RULE_EVALUATORS[type];
}
