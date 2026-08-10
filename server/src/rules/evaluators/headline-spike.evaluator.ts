import { z } from 'zod';
import { averageSentiment, countWithin } from '../indicators';
import type { RuleEvaluatorEntry } from '../rule.types';

export const headlineSpikeParamsSchema = z.object({
  windowMinutes: z.number().positive(),
  headlineThreshold: z.number().int().positive(),
});

/**
 * Fires when coverage of a ticker clusters. News breaks at any hour, so this
 * rule is not gated on the regular session.
 * See `docs/algorithms/headline-spike.md`.
 */
export const headlineSpikeEvaluator: RuleEvaluatorEntry = {
  requiresRegularSession: false,
  lookbackMinutes: (params) =>
    headlineSpikeParamsSchema.parse(params).windowMinutes,
  evaluate: (context, rawParams) => {
    const params = headlineSpikeParamsSchema.parse(rawParams);
    const windowMs = params.windowMinutes * 60_000;

    const timestamps = context.news.map((article) => article.publishedAt);
    const count = countWithin(timestamps, windowMs, context.now);
    if (count < params.headlineThreshold) return null;

    const sentiment = averageSentiment(
      context.news
        .filter((article) => article.publishedAt >= context.now - windowMs)
        .map((article) => article.sentimentScore),
    );

    return {
      // A burst of coverage is not directional on its own. If the provider
      // shipped sentiment, use it; otherwise say neutral rather than guess.
      direction:
        sentiment === null || sentiment === 0
          ? 'neutral'
          : sentiment > 0
            ? 'bullish'
            : 'bearish',
      metrics: {
        headlineCount: count,
        headlineThreshold: params.headlineThreshold,
        windowMinutes: params.windowMinutes,
        averageSentiment: sentiment,
      },
    };
  },
};
