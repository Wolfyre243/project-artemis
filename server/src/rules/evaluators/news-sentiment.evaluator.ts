import { z } from 'zod';
import { averageSentiment } from '../indicators';
import type { RuleEvaluatorEntry } from '../rule.types';

export const newsSentimentParamsSchema = z.object({
  windowMinutes: z.number().positive(),
  /** Minimum articles carrying a score before the average means anything. */
  minimumArticles: z.number().int().positive().default(2),
  positiveThreshold: z.number().min(-1).max(1).default(0.35),
  negativeThreshold: z.number().min(-1).max(1).default(-0.35),
});

/**
 * Fires when recent coverage skews strongly positive or negative, using the
 * provider's own sentiment score — never a language model
 * (`docs/PLAN.md` §5). See `docs/algorithms/headline-spike.md`.
 */
export const newsSentimentEvaluator: RuleEvaluatorEntry = {
  requiresRegularSession: false,
  lookbackMinutes: (params) =>
    newsSentimentParamsSchema.parse(params).windowMinutes,
  evaluate: (context, rawParams) => {
    const params = newsSentimentParamsSchema.parse(rawParams);
    const windowMs = params.windowMinutes * 60_000;

    const scored = context.news
      .filter((article) => article.publishedAt >= context.now - windowMs)
      .map((article) => article.sentimentScore)
      .filter((score): score is number => score !== null);

    if (scored.length < params.minimumArticles) return null;

    const average = averageSentiment(scored);
    if (average === null) return null;

    const bullish = average >= params.positiveThreshold;
    const bearish = average <= params.negativeThreshold;
    if (!bullish && !bearish) return null;

    return {
      direction: bullish ? 'bullish' : 'bearish',
      metrics: {
        averageSentiment: average,
        articleCount: scored.length,
        windowMinutes: params.windowMinutes,
        positiveThreshold: params.positiveThreshold,
        negativeThreshold: params.negativeThreshold,
      },
    };
  },
};
