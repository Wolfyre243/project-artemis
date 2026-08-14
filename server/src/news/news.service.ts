import { Inject, Injectable, Logger } from '@nestjs/common';
import type { NewsArticle } from '@artemis/shared';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  news as newsTable,
  source as sourceTable,
  ticker as tickerTable,
  tickerNews as tickerNewsTable,
} from '@/db/schema';
import { MarketStateService } from '@/state/market-state.service';
import { headlineFingerprint } from './headline-fingerprint';
import { extractSymbols } from './symbol-extractor';
import { TickerUniverseService } from './ticker-universe.service';

/** How long a seen article id is remembered in Redis. */
const ARTICLE_DEDUP_TTL_SECONDS = 7 * 24 * 60 * 60;

/** An article that made it through dedup, with its resolved symbols. */
export interface IngestedArticle {
  /** The `news` row id, so downstream consumers can reference it durably. */
  newsId: string;
  article: NewsArticle;
  symbols: string[];
}

export interface IngestResult {
  persisted: IngestedArticle[];
  /** Symbols already in the `ticker` table — these go to the rule engine. */
  knownSymbols: string[];
  /** Symbols not on the watchlist — these go to the recommendation scan. */
  unknownSymbols: string[];
}

/**
 * Normalizes, deduplicates and persists news, then feeds it into exactly the
 * same rule path the price side uses (`docs/PLAN.md` §4.2).
 */
@Injectable()
export class NewsService {
  private readonly logger = new Logger(NewsService.name);

  /** slug -> source.id, so a poll does not re-query for every article. */
  private readonly sourceIds = new Map<string, string>();

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly state: MarketStateService,
    private readonly universe: TickerUniverseService,
  ) {}

  async ingest(articles: readonly NewsArticle[]): Promise<IngestResult> {
    const persisted: IngestedArticle[] = [];
    const known = new Set<string>();
    const unknown = new Set<string>();

    const trackedSymbols = await this.loadTrackedSymbols();

    for (const article of articles) {
      // Two layers of dedup: Redis absorbs the common case cheaply, and the
      // unique constraint on news.external_id is the durable backstop.
      const duplicate = await this.state.isDuplicateArticle(
        article.externalId,
        ARTICLE_DEDUP_TTL_SECONDS,
      );
      if (duplicate) continue;

      const symbols = this.resolveSymbols(article);

      try {
        const newsId = await this.persist(article, symbols, trackedSymbols);
        if (!newsId) continue;

        persisted.push({ newsId, article, symbols });

        for (const symbol of symbols) {
          await this.state.recordMention(
            symbol,
            article.externalId,
            article.publishedAt,
          );

          if (trackedSymbols.has(symbol)) {
            await this.state.recordNews(symbol, {
              externalId: article.externalId,
              publishedAt: article.publishedAt,
              sentimentScore: article.sentimentScore,
            });
            known.add(symbol);
          } else {
            unknown.add(symbol);
          }
        }
      } catch (error) {
        this.logger.warn(
          `Failed to persist ${article.externalId}: ${(error as Error).message}`,
        );
      }
    }

    return {
      persisted,
      knownSymbols: [...known],
      unknownSymbols: [...unknown],
    };
  }

  /** Symbols the provider tagged, plus anything the extractor finds in the text. */
  private resolveSymbols(article: NewsArticle): string[] {
    const text = `${article.headline} ${article.summary ?? ''}`;
    const extracted = extractSymbols(text, this.universe.current).symbols;
    return [...new Set([...article.symbols, ...extracted])];
  }

  /** @returns the news row id, or null when the article already existed. */
  private async persist(
    article: NewsArticle,
    symbols: readonly string[],
    trackedSymbols: ReadonlySet<string>,
  ): Promise<string | null> {
    const sourceId = await this.ensureSource(article.publisher);

    const [row] = await this.db
      .insert(newsTable)
      .values({
        externalId: article.externalId,
        headline: article.headline,
        summary: article.summary,
        url: article.url,
        sourceId,
        publishedAt: new Date(article.publishedAt),
        sentimentScore: article.sentimentScore,
        headlineFingerprint: headlineFingerprint(article.headline),
      })
      .onConflictDoNothing({ target: newsTable.externalId })
      .returning({ id: newsTable.id });

    if (!row) return null;

    // Only symbols that already exist in `ticker` can be linked — the junction
    // has a foreign key, and discovered symbols are not inserted until the
    // recommendation scan decides they are worth tracking.
    const linkable = symbols.filter((symbol) => trackedSymbols.has(symbol));
    if (linkable.length > 0) {
      await this.db
        .insert(tickerNewsTable)
        .values(linkable.map((symbol) => ({ symbol, newsId: row.id })))
        .onConflictDoNothing();
    }

    return row.id;
  }

  private async ensureSource(publisher: string): Promise<string> {
    const slug = toSlug(publisher);
    const cached = this.sourceIds.get(slug);
    if (cached) return cached;

    const [row] = await this.db
      .insert(sourceTable)
      .values({ slug, name: publisher })
      .onConflictDoUpdate({
        target: sourceTable.slug,
        set: { name: publisher },
      })
      .returning({ id: sourceTable.id });

    if (!row) throw new Error(`Could not upsert source "${publisher}"`);

    this.sourceIds.set(slug, row.id);
    return row.id;
  }

  /** Symbols currently in the `ticker` table. */
  private async loadTrackedSymbols(): Promise<Set<string>> {
    const rows = await this.db
      .select({ symbol: tickerTable.symbol })
      .from(tickerTable);
    return new Set(rows.map((row) => row.symbol));
  }
}

function toSlug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100)
    .padEnd(1, 'x');
}
