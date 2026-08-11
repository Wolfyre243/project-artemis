import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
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
import {
  DIGEST_JOB,
  DIGEST_QUEUE,
  HOURLY_DIGEST_JOB,
} from '@/queue/queue.constants';
import { percentChange } from '@/rules/indicators';
import {
  formatFiveMinuteDigest,
  formatHourlyDigest,
  type DigestHeadline,
  type DigestRecommendation,
  type PriceMove,
} from './digest.formatter';
import { TelegramService } from './telegram.service';

const FIVE_MINUTES_MS = 5 * 60_000;
const ONE_HOUR_MS = 60 * 60_000;

const SCHEDULERS = {
  [DIGEST_JOB]: { id: 'digest-every-5m', every: FIVE_MINUTES_MS },
  [HOURLY_DIGEST_JOB]: { id: 'digest-every-1h', every: ONE_HOUR_MS },
};

/** How many headlines each digest shows. */
const FIVE_MINUTE_HEADLINES = 5;
const HOURLY_HEADLINES = 8;

/**
 * Periodic summaries so the channel stays informative between individual alerts
 * (`docs/PLAN.md` §3).
 *
 * Both digests are repeatable queue jobs rather than plain crons, so they
 * inherit the queue's retry and concurrency behaviour, and they share one queue
 * because BullMQ binds a worker to a queue, not to a job name.
 */
@Processor(DIGEST_QUEUE, { concurrency: 1 })
export class DigestProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(DigestProcessor.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly telegram: TelegramService,
    @InjectQueue(DIGEST_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    // Idempotent: re-registering the same scheduler id updates it rather than
    // creating a second one, so restarts do not multiply the digests.
    for (const [name, scheduler] of Object.entries(SCHEDULERS)) {
      await this.queue.upsertJobScheduler(
        scheduler.id,
        { every: scheduler.every },
        { name },
      );
    }
    this.logger.log('Digests scheduled: every 5 minutes and hourly');
  }

  async process(job: Job): Promise<void> {
    if (job.name === HOURLY_DIGEST_JOB) {
      await this.sendHourly();
      return;
    }
    await this.sendFiveMinute();
  }

  private async sendFiveMinute(): Promise<void> {
    const since = new Date(Date.now() - FIVE_MINUTES_MS);

    const [signals, recommendations, headlines, articleCount] =
      await Promise.all([
        this.recentSignals(since),
        this.recentRecommendations(since),
        this.recentHeadlines(since, FIVE_MINUTE_HEADLINES),
        this.countArticles(since),
      ]);

    const message = formatFiveMinuteDigest({
      signals,
      recommendations,
      headlines,
      articleCount,
    });
    if (!message) return;

    await this.telegram.sendMarkdown(message);
    this.logger.log(
      `Digest sent: ${signals.length} signal(s), ${recommendations.length} candidate(s), ${articleCount} article(s), ${headlines.length} headline(s)`,
    );
  }

  private async sendHourly(): Promise<void> {
    const since = new Date(Date.now() - ONE_HOUR_MS);

    const [moves, headlines, signals, recommendations, articleCount] =
      await Promise.all([
        this.priceMoves(since),
        this.recentHeadlines(since, HOURLY_HEADLINES),
        this.recentSignals(since),
        this.recentRecommendations(since),
        this.countArticles(since),
      ]);

    const message = formatHourlyDigest({
      moves,
      headlines,
      signalCount: signals.length,
      recommendations,
      articleCount,
    });
    if (!message) return;

    await this.telegram.sendMarkdown(message);
    this.logger.log(
      `Hourly digest sent: ${moves.length} mover(s), ${headlines.length} headline(s), ${signals.length} signal(s)`,
    );
  }

  /**
   * Reconstructs each ticker's hour from its 1-minute bars: open of the first
   * bar, close of the last, extremes and total volume across the window.
   *
   * Bars are the right source rather than the Redis tick window, which only
   * retains an hour by configuration and holds nothing for symbols the stream
   * was not covering.
   */
  private async priceMoves(since: Date): Promise<PriceMove[]> {
    const bars = await this.db
      .select({
        symbol: barTable.symbol,
        openTime: barTable.openTime,
        open: barTable.open,
        high: barTable.high,
        low: barTable.low,
        close: barTable.close,
        volume: barTable.volume,
      })
      .from(barTable)
      .where(and(eq(barTable.interval, '1m'), gte(barTable.openTime, since)))
      .orderBy(barTable.symbol, barTable.openTime);

    const bySymbol = new Map<string, PriceMove>();

    for (const bar of bars) {
      const existing = bySymbol.get(bar.symbol);

      if (!existing) {
        // Bars arrive ordered by open time, so the first one seen is the open.
        bySymbol.set(bar.symbol, {
          symbol: bar.symbol,
          open: bar.open,
          close: bar.close,
          high: bar.high,
          low: bar.low,
          percentChange: percentChange(bar.open, bar.close),
          volume: bar.volume,
        });
        continue;
      }

      existing.close = bar.close;
      existing.high = Math.max(existing.high, bar.high);
      existing.low = Math.min(existing.low, bar.low);
      existing.volume += bar.volume;
      existing.percentChange = percentChange(existing.open, existing.close);
    }

    // Biggest absolute move first: that is what a reader scans for.
    return [...bySymbol.values()].sort(
      (left, right) =>
        Math.abs(right.percentChange ?? 0) - Math.abs(left.percentChange ?? 0),
    );
  }

  /**
   * Recent headlines, preferring articles that resolved to a ticker — those are
   * about a company rather than about the market in general.
   */
  private async recentHeadlines(
    since: Date,
    limit: number,
  ): Promise<DigestHeadline[]> {
    const articles = await this.db
      .select({
        id: newsTable.id,
        headline: newsTable.headline,
        url: newsTable.url,
        publishedAt: newsTable.publishedAt,
        publisher: sourceTable.name,
      })
      .from(newsTable)
      .leftJoin(sourceTable, eq(newsTable.sourceId, sourceTable.id))
      .where(gte(newsTable.createdAt, since.toISOString()))
      .orderBy(desc(newsTable.publishedAt))
      // Over-fetch so the ticker-linked ones can be promoted ahead of the rest.
      .limit(limit * 8);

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

    const headlines: DigestHeadline[] = articles.map((article) => ({
      headline: article.headline,
      url: article.url,
      publisher: article.publisher,
      publishedAt: article.publishedAt,
      symbols: symbolsByNews.get(article.id) ?? [],
    }));

    return headlines
      .sort((left, right) => {
        const linked =
          Number(right.symbols.length > 0) - Number(left.symbols.length > 0);
        if (linked !== 0) return linked;
        return right.publishedAt.getTime() - left.publishedAt.getTime();
      })
      .slice(0, limit);
  }

  private async recentSignals(since: Date) {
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

  private async recentRecommendations(
    since: Date,
  ): Promise<DigestRecommendation[]> {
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

  private async countArticles(since: Date): Promise<number> {
    const rows = await this.db
      .select({ id: newsTable.id })
      .from(newsTable)
      .where(gte(newsTable.createdAt, since.toISOString()));
    return rows.length;
  }
}
