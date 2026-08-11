import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { and, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { DiscoveryConfigProvider } from '@/config/discovery.config';
import { SystemConfigProvider } from '@/config/system.config';
import { UniverseConfigProvider } from '@/config/universe.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  recommendation as recommendationTable,
  sector as sectorTable,
  ticker as tickerTable,
} from '@/db/schema';
import { allocate, type AllocatableTicker } from './universe.allocator';

/** A tracked symbol, as the rest of the system needs to see it. */
export interface UniverseEntry {
  symbol: string;
  name: string | null;
  origin: 'watchlist' | 'discovered';
  ingestTier: 'stream' | 'poll' | 'dormant';
  sectorSlug: string | null;
  industry: string | null;
  score: number | null;
  sectorRelativeScore: number | null;
}

/**
 * The single source of truth for which symbols Artemis ingests.
 *
 * Before this existed, `WATCHLIST` *was* the universe: the stream, the quote
 * poller and the bar writer each iterated the same static env array, so a
 * symbol discovered at runtime could never receive price data no matter how
 * interesting it looked. Now the `ticker` table is the universe and
 * `WATCHLIST` is only its seed — the symbols pinned to live stream slots and
 * exempt from demotion.
 *
 * The cache is refreshed on a timer rather than read per tick for the same
 * reason `RuleService` caches rules: the tick handler must not touch Postgres.
 */
@Injectable()
export class UniverseService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(UniverseService.name);

  private entries: UniverseEntry[] = [];
  private streamSet: string[] = [];
  private pollSet: string[] = [];
  private bySymbol = new Map<string, UniverseEntry>();
  private refreshTimer?: NodeJS.Timeout;

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly system: SystemConfigProvider,
    private readonly config: UniverseConfigProvider,
    private readonly discovery: DiscoveryConfigProvider,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.reconcileWatchlist();
    await this.refresh();

    this.refreshTimer = setInterval(() => {
      void this.refresh();
    }, this.config.refreshIntervalSeconds * 1_000);
    this.refreshTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
  }

  /** Symbols currently on the live socket. */
  streamSymbols(): readonly string[] {
    return this.streamSet;
  }

  /** Symbols covered by the bulk REST poller instead of the socket. */
  pollSymbols(): readonly string[] {
    return this.pollSet;
  }

  /** Every symbol receiving price data, streamed or polled. */
  allSymbols(): string[] {
    return [...this.streamSet, ...this.pollSet];
  }

  get(symbol: string): UniverseEntry | undefined {
    return this.bySymbol.get(symbol);
  }

  sectorOf(symbol: string): string | null {
    return this.bySymbol.get(symbol)?.sectorSlug ?? null;
  }

  /** True for symbols that arrived through discovery rather than the env. */
  isDiscovered(symbol: string): boolean {
    return this.bySymbol.get(symbol)?.origin === 'discovered';
  }

  /**
   * Records that price data actually arrived. Drives demotion: a candidate
   * nobody is trading is indistinguishable from one that has stopped existing,
   * and both are a waste of a slot.
   */
  async markPriceSeen(symbols: readonly string[]): Promise<void> {
    if (symbols.length === 0) return;

    await this.db
      .update(tickerTable)
      .set({ lastPriceAt: new Date() })
      .where(inArray(tickerTable.symbol, [...symbols]));
  }

  /**
   * Reloads the tracked set and reassigns tiers.
   *
   * The allocation is written back to `ticker.ingest_tier` so the assignment is
   * inspectable in SQL rather than living only in this process's memory —
   * "why is this symbol not streaming" should be answerable without a debugger.
   */
  async refresh(): Promise<void> {
    try {
      const [rows, sectors] = await Promise.all([
        this.db
          .select({
            symbol: tickerTable.symbol,
            name: tickerTable.name,
            origin: tickerTable.origin,
            ingestTier: tickerTable.ingestTier,
            sectorSlug: sectorTable.slug,
            industry: tickerTable.industry,
            score: tickerTable.score,
            sectorRelativeScore: tickerTable.sectorRelativeScore,
            discoveredAt: tickerTable.discoveredAt,
          })
          .from(tickerTable)
          .leftJoin(sectorTable, eq(tickerTable.sectorId, sectorTable.id))
          .where(eq(tickerTable.isActive, true)),
        this.db
          .select({
            slug: sectorTable.slug,
            candidateQuota: sectorTable.candidateQuota,
          })
          .from(sectorTable)
          .where(eq(sectorTable.isActive, true)),
      ]);

      const allocatable: AllocatableTicker[] = rows.map((row) => ({
        symbol: row.symbol,
        origin: row.origin,
        sectorSlug: row.sectorSlug,
        score: row.score,
        sectorRelativeScore: row.sectorRelativeScore,
        discoveredAt: row.discoveredAt?.getTime() ?? null,
      }));

      const allocation = allocate(allocatable, sectors, {
        streamLimit: this.config.streamMaxSymbols,
        pollLimit: this.config.pollMaxSymbols,
      });

      const tierOf = new Map<string, UniverseEntry['ingestTier']>();
      for (const symbol of allocation.stream) tierOf.set(symbol, 'stream');
      for (const symbol of allocation.poll) tierOf.set(symbol, 'poll');
      for (const symbol of allocation.dormant) tierOf.set(symbol, 'dormant');

      this.entries = rows.map((row) => ({
        symbol: row.symbol,
        name: row.name,
        origin: row.origin,
        ingestTier: tierOf.get(row.symbol) ?? 'dormant',
        sectorSlug: row.sectorSlug,
        industry: row.industry,
        score: row.score,
        sectorRelativeScore: row.sectorRelativeScore,
      }));
      this.bySymbol = new Map(
        this.entries.map((entry) => [entry.symbol, entry]),
      );
      this.streamSet = allocation.stream;
      this.pollSet = allocation.poll;

      await this.persistTiers(rows, tierOf);

      this.logger.log(
        `Universe: ${allocation.stream.length} streamed / ` +
          `${allocation.poll.length} polled / ` +
          `${allocation.dormant.length} dormant`,
      );
      if (allocation.quotaBlocked.length > 0) {
        this.logger.debug(
          `Sector quota blocked ${allocation.quotaBlocked.length} candidate(s)`,
        );
      }
    } catch (error) {
      // A failed refresh keeps the previous allocation rather than emptying the
      // universe — a transient database blip must not stop ingestion.
      this.logger.error(
        `Universe refresh failed: ${(error as Error).message}`,
        (error as Error).stack,
      );
    }
  }

  /**
   * Promotes candidates that have proven themselves and retires ones that have
   * gone quiet.
   *
   * Without this the `ticker` table only ever grows and stale candidates squat
   * on slots that a fresh discovery could use. Watchlist symbols are exempt
   * from every branch here.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async runLifecycle(): Promise<void> {
    if (!this.discovery.enabled) return;

    try {
      const cutoff = new Date(
        Date.now() - this.discovery.candidateTtlHours * 60 * 60 * 1_000,
      );

      const stale = await this.db
        .update(tickerTable)
        .set({ ingestTier: 'dormant', isActive: false })
        .where(
          and(
            eq(tickerTable.origin, 'discovered'),
            eq(tickerTable.isActive, true),
            // Nothing has happened since it was admitted...
            or(
              isNull(tickerTable.lastEvaluatedAt),
              lt(tickerTable.lastEvaluatedAt, cutoff),
            ),
            // ...and it never got interesting enough to keep paying for.
            or(
              isNull(tickerTable.score),
              lt(tickerTable.score, this.discovery.alertScoreThreshold),
            ),
            lt(tickerTable.discoveredAt, cutoff),
          ),
        )
        .returning({ symbol: tickerTable.symbol });

      const promoted = await this.db
        .update(tickerTable)
        .set({ ingestTier: 'stream' })
        .where(
          and(
            eq(tickerTable.origin, 'discovered'),
            eq(tickerTable.isActive, true),
            ne(tickerTable.ingestTier, 'stream'),
            sql`${tickerTable.score} >= ${this.discovery.promotionScore}`,
          ),
        )
        .returning({ symbol: tickerTable.symbol });

      await this.settleRecommendations(
        promoted.map((row) => row.symbol),
        stale.map((row) => row.symbol),
      );

      if (stale.length > 0 || promoted.length > 0) {
        this.logger.log(
          `Lifecycle: promoted ${promoted.length}, retired ${stale.length}`,
        );
        await this.refresh();
      }
    } catch (error) {
      this.logger.error(
        `Universe lifecycle failed: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Upserts the `WATCHLIST` env var into `ticker`.
   *
   * Runs at every boot so the env var and the table cannot drift apart, which
   * they previously did: the seed's hardcoded list and `WATCHLIST` were two
   * independent lists that merely happened to agree.
   */
  private async reconcileWatchlist(): Promise<void> {
    if (this.system.watchlist.length === 0) {
      this.logger.warn(
        'WATCHLIST is empty — no symbols are pinned to stream slots',
      );
      return;
    }

    for (const symbol of this.system.watchlist) {
      await this.db
        .insert(tickerTable)
        .values({
          symbol,
          isActive: true,
          origin: 'watchlist',
          ingestTier: 'stream',
        })
        .onConflictDoUpdate({
          target: tickerTable.symbol,
          set: {
            isActive: true,
            // A symbol previously discovered and then added to the watchlist
            // is now a watchlist symbol: the user asking for it by name
            // outranks how it originally arrived.
            origin: 'watchlist',
            ingestTier: 'stream',
          },
        });
    }

    this.logger.log(
      `Watchlist reconciled: ${this.system.watchlist.length} pinned symbol(s)`,
    );
  }

  /** Writes back only the tiers that actually changed. */
  private async persistTiers(
    rows: readonly {
      symbol: string;
      ingestTier: UniverseEntry['ingestTier'];
    }[],
    tierOf: ReadonlyMap<string, UniverseEntry['ingestTier']>,
  ): Promise<void> {
    const changed = new Map<UniverseEntry['ingestTier'], string[]>();

    for (const row of rows) {
      const tier = tierOf.get(row.symbol) ?? 'dormant';
      if (tier === row.ingestTier) continue;
      const bucket = changed.get(tier) ?? [];
      bucket.push(row.symbol);
      changed.set(tier, bucket);
    }

    for (const [tier, symbols] of changed) {
      await this.db
        .update(tickerTable)
        .set({ ingestTier: tier })
        .where(inArray(tickerTable.symbol, symbols));
    }
  }

  /**
   * Closes out the recommendations that justified each candidate. The
   * `recommendation_status` enum has existed since Phase 1 with nothing ever
   * writing to it; this is the outcome it was waiting for.
   */
  private async settleRecommendations(
    promoted: readonly string[],
    rejected: readonly string[],
  ): Promise<void> {
    if (promoted.length > 0) {
      await this.db
        .update(recommendationTable)
        .set({ status: 'promoted' })
        .where(
          and(
            inArray(recommendationTable.symbol, [...promoted]),
            eq(recommendationTable.status, 'pending'),
          ),
        );
    }

    if (rejected.length > 0) {
      await this.db
        .update(recommendationTable)
        .set({ status: 'rejected' })
        .where(
          and(
            inArray(recommendationTable.symbol, [...rejected]),
            eq(recommendationTable.status, 'pending'),
          ),
        );
    }
  }
}
