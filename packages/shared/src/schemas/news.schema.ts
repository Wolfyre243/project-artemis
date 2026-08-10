import { z } from 'zod';
import { marketDataSourceSchema, symbolSchema } from './source.schema';

/**
 * A normalized news article.
 *
 * `sentimentScore` is whatever the provider bundles (Finnhub ships one). Per
 * `docs/PLAN.md` §5 it is consumed directly as a deterministic rule input — the
 * LLM is never asked to assess sentiment, which keeps the news rule tier as
 * AI-free as the price tier.
 */
export const newsArticleSchema = z.object({
  /**
   * Stable provider-side identifier, namespaced by provider so two adapters
   * reporting the same story cannot collide (e.g. `finnhub:7391882`). Backs the
   * unique constraint on `news.external_id`.
   */
  externalId: z.string().min(1),
  headline: z.string().min(1),
  summary: z.string().nullable().default(null),
  url: z.string().url().nullable().default(null),
  /** Publisher name, e.g. "Reuters". Persisted as a `source` row. */
  publisher: z.string().min(1),
  /** Which adapter fetched the article. */
  provider: marketDataSourceSchema,
  /** Epoch milliseconds. */
  publishedAt: z.number().int().positive(),
  /** Normalized to [-1, 1]; null when the provider reports none. */
  sentimentScore: z.number().min(-1).max(1).nullable().default(null),
  /** Tickers the article is about. Empty for unresolved general-market news. */
  symbols: z.array(symbolSchema).default([]),
});

export type NewsArticle = z.infer<typeof newsArticleSchema>;
