import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, notInArray } from 'drizzle-orm';
import { AiConfigProvider } from '@/config/ai.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  articleIntel as articleIntelTable,
  articleIntelSymbol as articleIntelSymbolTable,
  articleIntelTheme as articleIntelThemeTable,
  news as newsTable,
  sector as sectorTable,
  source as sourceTable,
  theme as themeTable,
} from '@/db/schema';
import { getSession } from '@/market/market-clock';
import { extractSymbols } from '@/news/symbol-extractor';
import { TickerUniverseService } from '@/news/ticker-universe.service';
import { MarketStateService } from '@/state/market-state.service';
import { AiBudgetService } from './ai-budget.service';
import { AiAdmissionService } from './ai-admission.service';
import {
  chunk,
  estimateTokens,
  headlineFingerprint,
  readingRejection,
  type ReadingRejection,
} from './article-intel.filter';
import {
  extractArticleIntel,
  renderArticles,
  type PromptArticle,
} from './chains/article-intel.chain';
import { CHAT_MODEL_TOKEN, type ChatModel } from './llm.provider';
import { validateIntel, type ValidatedIntel } from './intel.validator';

/** How long a headline fingerprint blocks re-reading. */
const HEADLINE_DEDUP_TTL_SECONDS = 48 * 60 * 60;

/** An article loaded from the database, ready to be filtered and read. */
interface LoadedArticle extends PromptArticle {
  newsId: string;
  symbolCount: number;
}

/**
 * The LLM reading pass over ingested news.
 *
 * Runs off a queue rather than inline in the news poller: an LLM round trip is
 * seconds and the poller is guarded by a `running` flag, so reading inline would
 * stall the next poll behind the model.
 *
 * Cost discipline is the design, not an afterthought. In order, before a single
 * token is spent: articles already read are skipped by id, stubs and syndicated
 * rewrites are dropped by `readingRejection`, the survivors are capped at
 * `AI_MAX_ARTICLES_PER_PASS`, and what remains is sent in batches of
 * `AI_ARTICLE_BATCH_SIZE` against a day-scoped Redis budget that refuses rather
 * than overspends.
 */
@Injectable()
export class ArticleIntelService {
  private readonly logger = new Logger(ArticleIntelService.name);

  /** slug -> theme.id, so a pass does not re-query per article. */
  private readonly themeIds = new Map<string, string>();

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    @Inject(CHAT_MODEL_TOKEN) private readonly model: ChatModel,
    private readonly budget: AiBudgetService,
    private readonly state: MarketStateService,
    private readonly universe: TickerUniverseService,
    private readonly admission: AiAdmissionService,
    private readonly config: AiConfigProvider,
  ) {}

  /**
   * Reads the given articles and acts on what they say.
   *
   * @returns symbols admitted to the universe as a result.
   */
  async read(newsIds: readonly string[]): Promise<string[]> {
    if (!this.config.enabled || newsIds.length === 0) return [];

    const session = getSession();
    if (session !== 'regular' && !this.config.analyzeOutsideSession) {
      this.logger.debug(`Skipping intel pass: session is ${session}`);
      return [];
    }

    const articles = await this.loadUnread(newsIds);
    if (articles.length === 0) return [];

    const { kept, rejections } = await this.prefilter(articles);
    this.logger.log(
      `Intel pass: ${articles.length} unread, ${kept.length} worth reading` +
        (rejections.size > 0 ? ` (${formatRejections(rejections)})` : ''),
    );
    if (kept.length === 0) return [];

    this.admission.beginPass();
    const admitted: string[] = [];
    for (const batch of chunk(kept, this.config.articleBatchSize)) {
      try {
        admitted.push(...(await this.readBatch(batch)));
      } catch (error) {
        // One failed batch must not lose the others. A budget refusal lands
        // here too, and is the expected way for a pass to stop early.
        this.logger.warn(`Intel batch failed: ${(error as Error).message}`);
        break;
      }
    }

    return admitted;
  }

  /** One model call, then persistence and admission for what it returned. */
  private async readBatch(batch: readonly LoadedArticle[]): Promise<string[]> {
    const estimate = estimateTokens(renderArticles(batch)) + PROMPT_OVERHEAD;

    const readings = await this.budget.spend(
      `article-intel x${batch.length}`,
      estimate,
      async () => {
        const { readings, tokens } = await extractArticleIntel(
          this.model,
          batch,
        );
        return { result: readings, tokens };
      },
    );

    const lookup = this.universe.current;
    const admitted: string[] = [];

    for (const reading of readings) {
      const article = batch[reading.articleIndex];
      if (!article) continue;

      const validated = validateIntel(reading, lookup);
      if (validated.droppedSymbols.length > 0) {
        // Worth a log line rather than silence: a model inventing tickers is
        // the failure mode the validator exists to catch, and a rising count
        // here is the signal to revisit the prompt.
        this.logger.debug(
          `Dropped unknown symbol(s) from ${article.newsId}: ${validated.droppedSymbols.join(', ')}`,
        );
      }

      const intelId = await this.persist(article.newsId, validated);
      if (!intelId) continue;

      admitted.push(...(await this.admission.review(validated, article)));
    }

    return admitted;
  }

  /**
   * Writes the reading and its junction rows.
   *
   * @returns the `article_intel` id, or null when this article already had a
   * reading (the unique constraint on `news_id` is the durable guard against
   * paying twice, in the same spirit as `news.external_id`).
   */
  private async persist(
    newsId: string,
    intel: ValidatedIntel,
  ): Promise<string | null> {
    const [row] = await this.db
      .insert(articleIntelTable)
      .values({
        newsId,
        catalyst: intel.catalyst,
        sentiment: intel.sentiment,
        forwardLooking: intel.forwardLooking,
        horizonDays: intel.horizonDays,
        novelty: intel.novelty,
        confidence: intel.confidence,
        rationale: intel.rationale,
        model: this.config.chatModel,
      })
      .onConflictDoNothing({ target: articleIntelTable.newsId })
      .returning({ id: articleIntelTable.id });

    if (!row) return null;

    if (intel.symbols.length > 0) {
      await this.db
        .insert(articleIntelSymbolTable)
        .values(
          intel.symbols.map((symbol) => ({
            intelId: row.id,
            symbol: symbol.symbol,
            role: symbol.role,
            direction: symbol.direction,
            confidence: symbol.confidence,
          })),
        )
        .onConflictDoNothing();
    }

    for (const theme of intel.themes) {
      const themeId = await this.ensureTheme(
        theme.slug,
        theme.label,
        intel.sector,
      );
      await this.db
        .insert(articleIntelThemeTable)
        .values({ intelId: row.id, themeId, strength: theme.strength })
        .onConflictDoNothing();
    }

    return row.id;
  }

  /** Upserts on `slug`, in the same style as `source` and `ticker`. */
  private async ensureTheme(
    slug: string,
    label: string,
    sector: ValidatedIntel['sector'],
  ): Promise<string> {
    const cached = this.themeIds.get(slug);
    if (cached) return cached;

    const sectorId = sector ? await this.sectorId(sector) : null;

    const [row] = await this.db
      .insert(themeTable)
      .values({ slug, label, sectorId })
      .onConflictDoUpdate({ target: themeTable.slug, set: { label } })
      .returning({ id: themeTable.id });

    if (!row) throw new Error(`Could not upsert theme "${slug}"`);

    this.themeIds.set(slug, row.id);
    return row.id;
  }

  private async sectorId(slug: string): Promise<string | null> {
    const [row] = await this.db
      .select({ id: sectorTable.id })
      .from(sectorTable)
      .where(eq(sectorTable.slug, slug))
      .limit(1);
    return row?.id ?? null;
  }

  /**
   * Articles that have not been read yet.
   *
   * The `notInArray` against `article_intel.news_id` is what makes a redelivered
   * job free: BullMQ retries, and a retry that re-read everything would charge
   * for the whole batch a second time.
   */
  private async loadUnread(
    newsIds: readonly string[],
  ): Promise<LoadedArticle[]> {
    const alreadyRead = this.db
      .select({ newsId: articleIntelTable.newsId })
      .from(articleIntelTable);

    const rows = await this.db
      .select({
        newsId: newsTable.id,
        headline: newsTable.headline,
        summary: newsTable.summary,
        publishedAt: newsTable.publishedAt,
        publisher: sourceTable.name,
      })
      .from(newsTable)
      .leftJoin(sourceTable, eq(newsTable.sourceId, sourceTable.id))
      .where(
        and(
          inArray(newsTable.id, [...newsIds]),
          notInArray(newsTable.id, alreadyRead),
        ),
      )
      .limit(this.config.maxArticlesPerPass);

    const lookup = this.universe.current;

    return rows.map((row) => ({
      newsId: row.newsId,
      headline: row.headline,
      summary: row.summary,
      publisher: row.publisher ?? 'unknown',
      publishedAt: row.publishedAt,
      symbolCount: extractSymbols(
        `${row.headline} ${row.summary ?? ''}`,
        lookup,
      ).symbols.length,
    }));
  }

  /**
   * The free gate. Everything rejected here costs nothing to reject.
   *
   * Headline claiming is done per article rather than by loading the whole seen
   * set: `SET NX` is one round trip and is atomic, so two workers reading
   * overlapping batches cannot both claim the same story.
   */
  private async prefilter(articles: readonly LoadedArticle[]): Promise<{
    kept: LoadedArticle[];
    rejections: Map<ReadingRejection, number>;
  }> {
    const kept: LoadedArticle[] = [];
    const rejections = new Map<ReadingRejection, number>();

    for (const article of articles) {
      const reason = readingRejection(article);
      if (reason) {
        rejections.set(reason, (rejections.get(reason) ?? 0) + 1);
        continue;
      }

      const claimed = await this.state.claimHeadline(
        headlineFingerprint(article.headline),
        HEADLINE_DEDUP_TTL_SECONDS,
      );
      if (!claimed) {
        rejections.set(
          'duplicate_headline',
          (rejections.get('duplicate_headline') ?? 0) + 1,
        );
        continue;
      }

      kept.push(article);
    }

    return { kept, rejections };
  }
}

/** Roughly the size of the fixed instructions, for the budget estimate. */
const PROMPT_OVERHEAD = 700;

function formatRejections(rejections: ReadonlyMap<string, number>): string {
  return [...rejections]
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => `${reason}:${count}`)
    .join(' ');
}
