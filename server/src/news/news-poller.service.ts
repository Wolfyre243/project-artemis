import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { SchedulerRegistry } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import type { NewsArticle } from '@artemis/shared';
import { AiConfigProvider } from '@/config/ai.config';
import { IngestionConfigProvider } from '@/config/ingestion.config';
import { MarketDataRegistry } from '@/market-data/market-data.registry';
import {
  AI_INTEL_QUEUE,
  ARTICLE_INTEL_JOB,
  type ArticleIntelJob,
} from '@/queue/queue.constants';
import { RuleService } from '@/rules/rule.service';
import { SignalService } from '@/signals/signal.service';
import { UniverseService } from '@/universe/universe.service';
import { NewsService, type IngestedArticle } from './news.service';
import { RecommendationService } from './recommendation.service';

const INTERVAL_NAME = 'news-poll';

/** How far back company news is requested on each poll. */
const COMPANY_NEWS_LOOKBACK_DAYS = 2;

/**
 * Two passes per `docs/PLAN.md` §4.1: per-ticker company news for the
 * watchlist, and general market news from every adapter that offers it.
 */
@Injectable()
export class NewsPollerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(NewsPollerService.name);
  private running = false;

  constructor(
    private readonly registry: MarketDataRegistry,
    private readonly news: NewsService,
    private readonly recommendations: RecommendationService,
    private readonly rules: RuleService,
    private readonly signals: SignalService,
    private readonly universe: UniverseService,
    private readonly config: IngestionConfigProvider,
    private readonly ai: AiConfigProvider,
    private readonly scheduler: SchedulerRegistry,
    @InjectQueue(AI_INTEL_QUEUE) private readonly intel: Queue<ArticleIntelJob>,
  ) {}

  onApplicationBootstrap(): void {
    const interval = setInterval(
      () => void this.poll(),
      this.config.newsPollIntervalSeconds * 1_000,
    );
    this.scheduler.addInterval(INTERVAL_NAME, interval);
    this.logger.log(
      `Polling news every ${this.config.newsPollIntervalSeconds}s`,
    );
  }

  onModuleDestroy(): void {
    if (this.scheduler.doesExist('interval', INTERVAL_NAME)) {
      this.scheduler.deleteInterval(INTERVAL_NAME);
    }
  }

  async poll(): Promise<void> {
    if (this.running) return;
    this.running = true;

    try {
      const articles = [
        ...(await this.fetchCompanyNews()),
        ...(await this.fetchGeneralNews()),
      ];
      if (articles.length === 0) return;

      const result = await this.news.ingest(articles);
      if (result.persisted.length === 0) return;

      this.logger.log(
        `Ingested ${result.persisted.length} article(s); ${result.knownSymbols.length} tracked, ${result.unknownSymbols.length} candidate symbol(s)`,
      );

      // Tracked symbols go straight through the ordinary rule path...
      for (const symbol of result.knownSymbols) {
        const triggered = await this.rules.evaluate(symbol, 'news');
        if (triggered.length > 0) {
          await this.signals.handleTriggers(symbol, 'news', triggered);
        }
      }

      // ...and everything else is a buy candidate until proven otherwise.
      await this.recommendations.review(
        result.unknownSymbols,
        result.persisted,
      );

      await this.enqueueIntel(result.persisted);
    } catch (error) {
      this.logger.error(`News poll failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Hands the newly persisted articles to the AI reading pass.
   *
   * A queue job rather than an inline call: an LLM round trip is seconds, this
   * method is guarded by a `running` flag, and reading inline would stall the
   * next poll behind the model. Skipped entirely when the AI layer is off, so
   * nothing accumulates on a queue with no consumer.
   */
  private async enqueueIntel(
    persisted: readonly IngestedArticle[],
  ): Promise<void> {
    if (!this.ai.enabled || persisted.length === 0) return;

    try {
      await this.intel.add(ARTICLE_INTEL_JOB, {
        newsIds: persisted.map((entry) => entry.newsId),
      });
    } catch (error) {
      // The articles are already persisted and the deterministic path has
      // already run; failing to queue the AI pass must not fail the poll.
      this.logger.warn(
        `Could not enqueue article intel: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Per-ticker news for the streamed tier only.
   *
   * This endpoint is one request per symbol against a 60/min budget, so it
   * deliberately does not follow the full universe: the polled tier's news
   * coverage comes from the general feed and the symbol extractor instead.
   */
  private async fetchCompanyNews(): Promise<NewsArticle[]> {
    const adapter = this.registry.primaryFor('companyNews');
    const symbols = this.universe.streamSymbols();
    if (!adapter || symbols.length === 0) return [];

    const to = new Date();
    const from = new Date(
      to.getTime() - COMPANY_NEWS_LOOKBACK_DAYS * 24 * 60 * 60 * 1_000,
    );

    const articles: NewsArticle[] = [];
    for (const symbol of symbols) {
      try {
        articles.push(...(await adapter.getCompanyNews(symbol, from, to)));
      } catch (error) {
        this.logger.warn(
          `Company news failed for ${symbol}: ${(error as Error).message}`,
        );
      }
    }
    return articles;
  }

  /** Every enabled adapter, not just the primary — coverage differs by source. */
  private async fetchGeneralNews(): Promise<NewsArticle[]> {
    const articles: NewsArticle[] = [];

    for (const adapter of this.registry.withCapability('generalNews')) {
      try {
        articles.push(...(await adapter.getGeneralNews()));
      } catch (error) {
        this.logger.warn(
          `General news failed for ${adapter.name}: ${(error as Error).message}`,
        );
      }
    }

    return articles;
  }
}
