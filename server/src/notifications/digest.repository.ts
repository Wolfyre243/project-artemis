import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  bar as barTable,
  news as newsTable,
  recommendation as recommendationTable,
  rule as ruleTable,
  signal as signalTable,
  source as sourceTable,
  tickerNews as tickerNewsTable,
} from '@/db/schema';
import { percentChange } from '@/rules/indicators';
import type {
  DigestHeadline,
  DigestRecommendation,
  PriceMove,
} from './digest.formatter';

/** One article in a window, with what corroboration needs to cluster it. */
export interface WindowArticle {
  newsId: string;
  headline: string;
  summary: string | null;
  url: string | null;
  publisher: string | null;
  fingerprint: string | null;
  publishedAt: number;
  symbols: string[];
}

/**
 * Everything a digest is built from, in one place.
 *
 * Extracted from `DigestProcessor` so the AI-written digest can read the same
 * window from the same queries. Two implementations of "what happened in the
 * last hour" would eventually disagree, and the disagreement would show up as
 * an AI digest describing a window the fallback digest does not.
 */
@Injectable()
export class DigestRepository {
  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
  ) {}

  /**
   * Reconstructs each ticker's window from its 1-minute bars: open of the
   * first bar, close of the last, extremes and total volume across it.
   *
   * Bars are the right source rather than the Redis tick window, which only
   * retains an hour by configuration and holds nothing for symbols the stream
   * was not covering.
   */
  async priceMoves(since: Date): Promise<PriceMove[]> {
    const bars = await this.db
      .select({
        symbol: barTable.symbol,
        open: barTable.open,
        high: barTable.high,
        low: barTable.low,
        close: barTable.close,
        volume: barTable.volume,
        openTime: barTable.openTime,
      })
      .from(barTable)
      .where(and(eq(barTable.interval, '1m'), gte(barTable.openTime, since)))
      .orderBy(barTable.symbol, barTable.openTime);

    const bySymbol = new Map<string, PriceMove>();
    for (const bar of bars) {
      const existing = bySymbol.get(bar.symbol);
      if (!existing) {
        bySymbol.set(bar.symbol, {
          symbol: bar.symbol,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          percentChange: 0,
        });
        continue;
      }

      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.close = bar.close;
      existing.volume += bar.volume;
    }

    const moves = [...bySymbol.values()];
    for (const move of moves) {
      move.percentChange = percentChange(move.open, move.close) ?? 0;
    }

    return moves.sort(
      (left, right) =>
        Math.abs(right.percentChange ?? 0) - Math.abs(left.percentChange ?? 0),
    );
  }

  /**
   * Recent headlines, preferring articles that resolved to a ticker — those are
   * about a company rather than about the market in general.
   */
  async recentHeadlines(since: Date, limit: number): Promise<DigestHeadline[]> {
    const articles = await this.windowArticles(since, limit * 8);
    if (articles.length === 0) return [];

    return articles
      .map((article) => ({
        headline: article.headline,
        url: article.url,
        publisher: article.publisher,
        publishedAt: new Date(article.publishedAt),
        symbols: article.symbols,
      }))
      .sort((left, right) => {
        const linked =
          Number(right.symbols.length > 0) - Number(left.symbols.length > 0);
        if (linked !== 0) return linked;
        return right.publishedAt.getTime() - left.publishedAt.getTime();
      })
      .slice(0, limit);
  }

  /**
   * The window's articles with their fingerprints, for the AI digest.
   *
   * Ordered newest-first and *not* deduplicated here — clustering is
   * `dedupeByFingerprint`'s job, and the raw count is itself reported ("47
   * articles ingested, 12 distinct stories").
   */
  async windowArticles(
    since: Date,
    limit: number,
    until?: Date,
  ): Promise<WindowArticle[]> {
    const bound = until
      ? and(
          gte(newsTable.createdAt, since.toISOString()),
          lte(newsTable.createdAt, until.toISOString()),
        )
      : gte(newsTable.createdAt, since.toISOString());

    const articles = await this.db
      .select({
        id: newsTable.id,
        headline: newsTable.headline,
        summary: newsTable.summary,
        url: newsTable.url,
        publishedAt: newsTable.publishedAt,
        fingerprint: newsTable.headlineFingerprint,
        publisher: sourceTable.name,
      })
      .from(newsTable)
      .leftJoin(sourceTable, eq(newsTable.sourceId, sourceTable.id))
      .where(bound)
      .orderBy(desc(newsTable.publishedAt))
      .limit(limit);

    if (articles.length === 0) return [];

    const links = await this.db
      .select({
        newsId: tickerNewsTable.newsId,
        symbol: tickerNewsTable.symbol,
      })
      .from(tickerNewsTable)
      .where(
        inArray(
          tickerNewsTable.newsId,
          articles.map((article) => article.id),
        ),
      );

    const symbolsByNews = new Map<string, string[]>();
    for (const link of links) {
      const existing = symbolsByNews.get(link.newsId) ?? [];
      existing.push(link.symbol);
      symbolsByNews.set(link.newsId, existing);
    }

    return articles.map((article) => ({
      newsId: article.id,
      headline: article.headline,
      summary: article.summary,
      url: article.url,
      publisher: article.publisher,
      fingerprint: article.fingerprint,
      publishedAt: article.publishedAt.getTime(),
      symbols: symbolsByNews.get(article.id) ?? [],
    }));
  }

  async recentSignals(since: Date) {
    return this.db
      .select({
        symbol: signalTable.symbol,
        direction: signalTable.direction,
        ruleName: ruleTable.name,
      })
      .from(signalTable)
      .innerJoin(ruleTable, eq(signalTable.ruleId, ruleTable.id))
      .where(gte(signalTable.triggeredAt, since))
      .orderBy(desc(signalTable.triggeredAt))
      .limit(20);
  }

  async recentRecommendations(since: Date): Promise<DigestRecommendation[]> {
    return this.db
      .select({
        symbol: recommendationTable.symbol,
        mentionCount: recommendationTable.mentionCount,
        kind: recommendationTable.kind,
        percentChange: recommendationTable.percentChange,
      })
      .from(recommendationTable)
      .where(gte(recommendationTable.createdAt, since.toISOString()))
      .limit(10);
  }

  async countArticles(since: Date): Promise<number> {
    const rows = await this.db
      .select({ id: newsTable.id })
      .from(newsTable)
      .where(gte(newsTable.createdAt, since.toISOString()));
    return rows.length;
  }
}
