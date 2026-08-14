import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, gte } from 'drizzle-orm';
import type { SignalDirection } from '@artemis/shared';
import { AiConfigProvider } from '@/config/ai.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  articleIntel as articleIntelTable,
  articleIntelSymbol as articleIntelSymbolTable,
  news as newsTable,
  source as sourceTable,
} from '@/db/schema';
import {
  computeCorroboration,
  type Corroboration,
  type CorroborationRow,
} from './corroboration';

/**
 * How much independent support a symbol has in the recent feed.
 *
 * Reads `article_intel_symbol` rather than `ticker_news` deliberately. The
 * junction only links symbols that are already in `ticker`, and it is never
 * backfilled once a symbol is promoted — so for exactly the candidates this is
 * asked about, it is empty. `article_intel_symbol` has no foreign key to
 * `ticker` for that reason, and carries an index on `symbol`.
 *
 * Everything here is SQL. Corroboration is free, which is the point: the
 * expensive call is only worth making once the cheap check says there is
 * something to corroborate.
 */
@Injectable()
export class CorroborationService {
  private readonly logger = new Logger(CorroborationService.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly config: AiConfigProvider,
  ) {}

  /**
   * @param stance the direction agreement is measured against.
   * @returns an empty corroboration on failure — a lookup error must refuse a
   * verdict, not crash the pass that requested it.
   */
  async forSymbol(
    symbol: string,
    stance: SignalDirection,
    now = Date.now(),
  ): Promise<Corroboration> {
    const since = new Date(
      now - this.config.corroborationWindowHours * 60 * 60 * 1_000,
    );

    try {
      const rows = await this.db
        .select({
          newsId: newsTable.id,
          headline: newsTable.headline,
          summary: newsTable.summary,
          url: newsTable.url,
          publisherSlug: sourceTable.slug,
          publisherName: sourceTable.name,
          fingerprint: newsTable.headlineFingerprint,
          publishedAt: newsTable.publishedAt,
          role: articleIntelSymbolTable.role,
          direction: articleIntelSymbolTable.direction,
          symbolConfidence: articleIntelSymbolTable.confidence,
          catalyst: articleIntelTable.catalyst,
          sentiment: articleIntelTable.sentiment,
        })
        .from(articleIntelSymbolTable)
        .innerJoin(
          articleIntelTable,
          eq(articleIntelTable.id, articleIntelSymbolTable.intelId),
        )
        .innerJoin(newsTable, eq(newsTable.id, articleIntelTable.newsId))
        .leftJoin(sourceTable, eq(sourceTable.id, newsTable.sourceId))
        .where(
          and(
            eq(articleIntelSymbolTable.symbol, symbol),
            gte(newsTable.publishedAt, since),
          ),
        )
        .orderBy(desc(newsTable.publishedAt))
        .limit(this.config.verdictMaxArticles * 4);

      const mapped: CorroborationRow[] = rows.map((row) => ({
        ...row,
        publishedAt: row.publishedAt.getTime(),
      }));

      return computeCorroboration(mapped, { now, stance });
    } catch (error) {
      this.logger.warn(
        `Corroboration lookup failed for ${symbol}: ${(error as Error).message}`,
      );
      return computeCorroboration([], { now, stance });
    }
  }
}
