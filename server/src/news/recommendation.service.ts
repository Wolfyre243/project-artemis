import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gte } from 'drizzle-orm';
import { RecommendationConfigProvider } from '@/config/recommendation.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  recommendation as recommendationTable,
  ticker as tickerTable,
} from '@/db/schema';
import { MarketDataRegistry } from '@/market-data/market-data.registry';
import { RuleService } from '@/rules/rule.service';
import { SignalService } from '@/signals/signal.service';
import { MarketStateService } from '@/state/market-state.service';
import { matchKeywords } from './symbol-extractor';
import type { IngestedArticle } from './news.service';
import { TickerUniverseService } from './ticker-universe.service';

/**
 * The broad-market scan: turns repeated, positively-worded coverage of an
 * off-watchlist symbol into a tracked ticker and a durable signal.
 *
 * Every gate here is a deterministic threshold — mention count, keyword
 * presence, optional price surge. No model is consulted, which is what keeps
 * this consistent with "AI explains, deterministic rules decide".
 */
@Injectable()
export class RecommendationService {
  private readonly logger = new Logger(RecommendationService.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly state: MarketStateService,
    private readonly registry: MarketDataRegistry,
    private readonly rules: RuleService,
    private readonly signals: SignalService,
    private readonly universe: TickerUniverseService,
    private readonly config: RecommendationConfigProvider,
  ) {}

  /**
   * Reviews the off-watchlist symbols seen in this poll.
   *
   * @returns symbols promoted to tracked tickers.
   */
  async review(
    candidates: readonly string[],
    articles: readonly IngestedArticle[],
  ): Promise<string[]> {
    const windowMs = this.config.windowMinutes * 60_000;
    const promoted: string[] = [];

    for (const symbol of candidates) {
      try {
        const mentionCount = await this.state.countMentions(symbol, windowMs);
        if (mentionCount < this.config.mentionThreshold) continue;

        const matched = this.keywordsFor(symbol, articles);
        // An empty keyword list disables the check rather than blocking
        // everything, so the feature can be turned off from the environment.
        if (this.config.keywords.length > 0 && matched.length === 0) continue;

        const percentChange = await this.percentChangeFor(symbol);
        if (
          this.config.priceSurgeThreshold !== null &&
          (percentChange === null ||
            percentChange < this.config.priceSurgeThreshold)
        ) {
          continue;
        }

        if (await this.alreadyRecommended(symbol, windowMs)) continue;

        await this.promote(symbol, mentionCount, matched, percentChange);
        promoted.push(symbol);
      } catch (error) {
        this.logger.warn(
          `Recommendation check failed for ${symbol}: ${(error as Error).message}`,
        );
      }
    }

    return promoted;
  }

  private keywordsFor(
    symbol: string,
    articles: readonly IngestedArticle[],
  ): string[] {
    const matched = new Set<string>();

    for (const { article, symbols } of articles) {
      if (!symbols.includes(symbol)) continue;
      const text = `${article.headline} ${article.summary ?? ''}`;
      for (const keyword of matchKeywords(text, this.config.keywords)) {
        matched.add(keyword);
      }
    }

    return [...matched];
  }

  /** Live same-day percent change, or null when no adapter can supply one. */
  private async percentChangeFor(symbol: string): Promise<number | null> {
    if (this.config.priceSurgeThreshold === null) return null;

    const adapter = this.registry.primaryFor('quote');
    if (!adapter) return null;

    try {
      const quote = await adapter.getQuote(symbol);
      return quote.percentChange;
    } catch (error) {
      this.logger.warn(
        `Quote lookup failed for candidate ${symbol}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** Suppresses repeat recommendations for the same symbol inside the window. */
  private async alreadyRecommended(
    symbol: string,
    windowMs: number,
  ): Promise<boolean> {
    const since = new Date(Date.now() - windowMs).toISOString();
    const rows = await this.db
      .select({ id: recommendationTable.id })
      .from(recommendationTable)
      .where(
        and(
          eq(recommendationTable.symbol, symbol),
          gte(recommendationTable.createdAt, since),
        ),
      )
      .limit(1);

    return rows.length > 0;
  }

  private async promote(
    symbol: string,
    mentionCount: number,
    matchedKeywords: string[],
    percentChange: number | null,
  ): Promise<void> {
    const entry = this.universe.current.get(symbol);

    // The ticker row must exist before the recommendation and signal rows,
    // which both reference it.
    await this.db
      .insert(tickerTable)
      .values({
        symbol,
        name: entry?.name ?? null,
        exchange: entry?.exchange ?? null,
        origin: 'discovered',
        // Polled rather than streamed: a news-sourced candidate has not proven
        // anything yet, and the socket's slots are scarce.
        ingestTier: 'poll',
        discoverySource: 'news',
        discoveredAt: new Date(),
        isActive: true,
      })
      .onConflictDoUpdate({
        target: tickerTable.symbol,
        set: { isActive: true },
      });

    await this.db.insert(recommendationTable).values({
      symbol,
      kind: 'news_mention',
      mentionCount,
      windowMinutes: this.config.windowMinutes,
      matchedKeywords,
      percentChange,
    });

    this.logger.log(
      `RECOMMENDATION ${symbol}: ${mentionCount} mentions, keywords [${matchedKeywords.join(', ')}], change ${percentChange ?? 'n/a'}`,
    );

    // Runs the same rule engine and the same cooldown gate as every other
    // trigger, so a recommendation is visible to the decision engine as an
    // ordinary signal row rather than as a special case.
    const triggered = await this.rules.evaluate(symbol, 'news');
    if (triggered.length > 0) {
      await this.signals.handleTriggers(symbol, 'news', triggered);
    }
  }
}
