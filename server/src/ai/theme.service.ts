import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { AiConfigProvider } from '@/config/ai.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  articleIntel as articleIntelTable,
  articleIntelSymbol as articleIntelSymbolTable,
  articleIntelTheme as articleIntelThemeTable,
  news as newsTable,
  sector as sectorTable,
  theme as themeTable,
  themeSnapshot as themeSnapshotTable,
} from '@/db/schema';
import { formatAiTheme } from '@/notifications/ai.formatter';
import {
  AI_MESSAGE_JOB,
  ALERTS_QUEUE,
  type AiMessageJob,
} from '@/queue/queue.constants';
import { REDIS_CLIENT_TOKEN, type RedisClient } from '@/redis/redis.module';
import { AiBudgetService } from './ai-budget.service';
import { estimateTokens } from './article-intel.filter';
import { renderThemeContext, summarizeTheme } from './chains/theme.chain';
import { EventService } from './event.service';
import {
  computeThemeMomentum,
  DEFAULT_MOMENTUM_OPTIONS,
  isEmerging,
  type ThemeMention,
  type ThemeMomentum,
} from './theme-momentum';
import { CHAT_MODEL_TOKEN, type ChatModel } from './llm.provider';

const HOUR_MS = 60 * 60 * 1_000;
/** Headlines shown to the model when describing a theme. */
const MAX_HEADLINES = 6;
/** Roughly the fixed instructions. */
const PROMPT_OVERHEAD = 400;
/**
 * A theme is announced at most once a day. Coverage rates stay elevated for
 * hours after a breakout, and re-announcing the same narrative every half hour
 * would both cost money and train the reader to ignore the channel.
 */
const ANNOUNCE_COOLDOWN_SECONDS = 24 * 60 * 60;

/**
 * Which narratives the market is starting to talk about — the "growing sectors"
 * half of the AI layer.
 *
 * The detection half is free: `computeThemeMomentum` is pure arithmetic over rows
 * already in Postgres, and it runs over every theme on every pass. A model is
 * only asked to describe a theme that has *already* cleared the statistical bar,
 * so the recurring cost is proportional to the number of genuine breakouts
 * rather than to the size of the news feed.
 */
@Injectable()
export class ThemeService {
  private readonly logger = new Logger(ThemeService.name);
  private running = false;

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    @Inject(REDIS_CLIENT_TOKEN) private readonly redis: RedisClient,
    @Inject(CHAT_MODEL_TOKEN) private readonly model: ChatModel,
    @InjectQueue(ALERTS_QUEUE) private readonly alerts: Queue<AiMessageJob>,
    private readonly budget: AiBudgetService,
    private readonly events: EventService,
    private readonly config: AiConfigProvider,
  ) {}

  /** One scan: aggregate, snapshot, then describe whatever broke out. */
  async scan(): Promise<void> {
    if (!this.config.enabled || this.running) return;
    this.running = true;

    try {
      const mentions = await this.loadMentions();
      if (mentions.length === 0) return;

      const momentum = computeThemeMomentum(mentions, {
        now: Date.now(),
        ...DEFAULT_MOMENTUM_OPTIONS,
      });

      await this.recordSnapshots(momentum);

      const emerging = momentum
        .filter((entry) =>
          isEmerging(
            entry,
            this.config.themeMomentumZ,
            this.config.themeMinSymbols,
          ),
        )
        .sort(
          (left, right) =>
            (right.momentumZScore ?? 0) - (left.momentumZScore ?? 0),
        );

      this.logger.log(
        `Theme scan: ${momentum.length} theme(s), ${emerging.length} emerging`,
      );

      for (const entry of emerging) {
        try {
          await this.describe(entry);
        } catch (error) {
          this.logger.warn(
            `Theme summary failed for ${entry.themeSlug}: ${(error as Error).message}`,
          );
          if ((error as Error).name === 'AiBudgetExhaustedError') break;
        }
      }
    } catch (error) {
      this.logger.error(`Theme scan failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** One LLM call, and only for a theme that already cleared the bar. */
  private async describe(momentum: ThemeMomentum): Promise<void> {
    if (!(await this.claimAnnouncement(momentum.themeSlug))) return;

    const [row] = await this.db
      .select({
        id: themeTable.id,
        label: themeTable.label,
        sectorSlug: sectorTable.slug,
      })
      .from(themeTable)
      .leftJoin(sectorTable, eq(themeTable.sectorId, sectorTable.id))
      .where(eq(themeTable.slug, momentum.themeSlug))
      .limit(1);

    if (!row) return;

    const context = {
      label: row.label,
      sectorSlug: row.sectorSlug,
      articleCount: momentum.articleCount,
      momentumZScore: momentum.momentumZScore,
      meanSentiment: momentum.meanSentiment,
      symbols: momentum.symbols,
      headlines: await this.headlinesFor(row.id),
    };

    const estimate =
      estimateTokens(renderThemeContext(context)) + PROMPT_OVERHEAD;

    const summary = await this.budget.spend(
      `theme ${momentum.themeSlug}`,
      estimate,
      async () => {
        const { summary, tokens } = await summarizeTheme(this.model, context);
        return { result: summary, tokens };
      },
    );

    await this.alerts.add(AI_MESSAGE_JOB, {
      text: formatAiTheme({
        label: row.label,
        sectorSlug: row.sectorSlug,
        momentumZScore: momentum.momentumZScore,
        articleCount: momentum.articleCount,
        meanSentiment: momentum.meanSentiment,
        symbols: momentum.symbols,
        summary,
      }),
    });

    // Symbol-less on purpose: a theme spans several companies, and attributing
    // it to one of them would make the retrieval for that symbol misleading.
    await this.events.record({
      kind: 'theme_scan',
      symbol: null,
      summary,
      model: this.config.chatModel,
    });

    this.logger.log(
      `EMERGING THEME ${momentum.themeSlug}: ${momentum.articleCount} article(s), ` +
        `${momentum.momentumZScore?.toFixed(1) ?? 'n/a'}σ, ` +
        `[${momentum.symbols.join(', ')}]`,
    );
  }

  /**
   * Every theme mention in the baseline window, flattened for the pure
   * aggregator.
   *
   * One query rather than one per theme: the aggregation is in-process precisely
   * so the database is touched once, and a per-theme query would turn a free
   * calculation into N round trips every thirty minutes.
   */
  private async loadMentions(): Promise<ThemeMention[]> {
    const since = new Date(
      Date.now() - DEFAULT_MOMENTUM_OPTIONS.baselineHours * HOUR_MS,
    );

    const rows = await this.db
      .select({
        themeSlug: themeTable.slug,
        readAt: articleIntelTable.createdAt,
        sentiment: articleIntelTable.sentiment,
        intelId: articleIntelTable.id,
      })
      .from(articleIntelThemeTable)
      .innerJoin(
        articleIntelTable,
        eq(articleIntelThemeTable.intelId, articleIntelTable.id),
      )
      .innerJoin(themeTable, eq(articleIntelThemeTable.themeId, themeTable.id))
      .where(gte(articleIntelTable.createdAt, since.toISOString()));

    if (rows.length === 0) return [];

    const symbolsByIntel = await this.primarySymbols(
      rows.map((row) => row.intelId),
    );

    // One mention per (theme, symbol) pair, so `distinctSymbols` counts the
    // breadth of a theme rather than the number of articles about it. Articles
    // that named no tradable symbol still count toward the rate — the coverage
    // rate is the signal, and a story with no ticker in it is still coverage.
    return rows.flatMap((row) => {
      const symbols = symbolsByIntel.get(row.intelId) ?? [null];
      return symbols.map((symbol) => ({
        themeSlug: row.themeSlug,
        readAt: new Date(row.readAt).getTime(),
        symbol,
        sentiment: row.sentiment,
      }));
    });
  }

  private async primarySymbols(
    intelIds: readonly string[],
  ): Promise<Map<string, (string | null)[]>> {
    const rows = await this.db
      .select({
        intelId: articleIntelSymbolTable.intelId,
        symbol: articleIntelSymbolTable.symbol,
      })
      .from(articleIntelSymbolTable)
      .where(
        and(
          inArray(articleIntelSymbolTable.intelId, [...intelIds]),
          eq(articleIntelSymbolTable.role, 'primary'),
        ),
      );

    const byIntel = new Map<string, (string | null)[]>();
    for (const row of rows) {
      const existing = byIntel.get(row.intelId) ?? [];
      existing.push(row.symbol);
      byIntel.set(row.intelId, existing);
    }
    return byIntel;
  }

  /** One row per theme per scan, so momentum is inspectable in SQL later. */
  private async recordSnapshots(
    momentum: readonly ThemeMomentum[],
  ): Promise<void> {
    const ids = await this.themeIds(momentum.map((entry) => entry.themeSlug));

    const rows = momentum
      .map((entry) => {
        const themeId = ids.get(entry.themeSlug);
        return themeId
          ? {
              themeId,
              articleCount: entry.articleCount,
              distinctSymbols: entry.distinctSymbols,
              meanSentiment: entry.meanSentiment,
              momentumZScore: entry.momentumZScore,
              sampleSize: entry.sampleSize,
            }
          : null;
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    if (rows.length > 0) {
      await this.db.insert(themeSnapshotTable).values(rows);
    }
  }

  private async themeIds(
    slugs: readonly string[],
  ): Promise<Map<string, string>> {
    if (slugs.length === 0) return new Map();

    const rows = await this.db
      .select({ id: themeTable.id, slug: themeTable.slug })
      .from(themeTable)
      .where(inArray(themeTable.slug, [...slugs]));

    return new Map(rows.map((row) => [row.slug, row.id]));
  }

  private async headlinesFor(themeId: string): Promise<string[]> {
    const rows = await this.db
      .select({ headline: newsTable.headline })
      .from(articleIntelThemeTable)
      .innerJoin(
        articleIntelTable,
        eq(articleIntelThemeTable.intelId, articleIntelTable.id),
      )
      .innerJoin(newsTable, eq(articleIntelTable.newsId, newsTable.id))
      .where(eq(articleIntelThemeTable.themeId, themeId))
      .orderBy(desc(newsTable.publishedAt))
      .limit(MAX_HEADLINES);

    return rows.map((row) => row.headline);
  }

  /** `SET NX EX`, the same one-command claim the cooldown gate uses. */
  private async claimAnnouncement(slug: string): Promise<boolean> {
    const result = await this.redis.set(
      `cooldown:theme:${slug}`,
      '1',
      'EX',
      ANNOUNCE_COOLDOWN_SECONDS,
      'NX',
    );
    return result === 'OK';
  }
}
