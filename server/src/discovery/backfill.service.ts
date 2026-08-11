import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Bar } from '@artemis/shared';
import { IngestionConfigProvider } from '@/config/ingestion.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import { bar as barTable } from '@/db/schema';
import { MarketDataRegistry } from '@/market-data/market-data.registry';
import { MarketStateService } from '@/state/market-state.service';

/**
 * Gives a newly admitted candidate the price history its rules need.
 *
 * This closes the gap that made discovery pointless before: a symbol written to
 * `ticker` with `origin='discovered'` received no ticks and no bars, so its
 * Redis windows stayed empty and `rsi`, `sma_cross`, `pct_move` and
 * `volume_ratio` could never fire for it. The only rule that could fire was
 * `mention_spike`, which is directionless, so the score pinned at exactly 50
 * and a discovered stock was structurally incapable of ever looking
 * interesting.
 *
 * RSI(14) alone needs 15 closes. Waiting to accumulate those live means a
 * candidate found on a 6% move is blind for the fifteen minutes that move is
 * actually happening — which is the entire window worth reacting to.
 */
@Injectable()
export class BackfillService {
  private readonly logger = new Logger(BackfillService.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly registry: MarketDataRegistry,
    private readonly state: MarketStateService,
    private readonly config: IngestionConfigProvider,
  ) {}

  /**
   * Loads 1m history for each symbol into Redis and Postgres.
   *
   * @returns symbols that received at least one bar.
   */
  async backfill(symbols: readonly string[]): Promise<string[]> {
    if (symbols.length === 0) return [];

    const bulk = this.registry.primaryFor('bulkBars');
    const single = this.registry.primaryFor('bars');

    try {
      const history = bulk?.getBarsBulk
        ? await bulk.getBarsBulk(symbols, '1m', this.config.barHistoryLimit)
        : await this.fetchIndividually(symbols, single);

      const filled: string[] = [];
      for (const [symbol, bars] of history) {
        if (bars.length === 0) continue;
        await this.store(bars);
        filled.push(symbol);
      }

      if (filled.length > 0) {
        this.logger.log(
          `Backfilled 1m history for ${filled.length}/${symbols.length} candidate(s)`,
        );
      }
      return filled;
    } catch (error) {
      // A failed backfill is not fatal: the candidate is still tracked and will
      // accumulate its own history from the poller, just more slowly.
      this.logger.warn(`Backfill failed: ${(error as Error).message}`);
      return [];
    }
  }

  /**
   * One request per symbol, for providers without a multi-symbol endpoint.
   * Deliberately the fallback: on an 8-credit/minute provider this is the
   * difference between a backfill taking seconds and taking a quarter of an
   * hour.
   */
  private async fetchIndividually(
    symbols: readonly string[],
    adapter: ReturnType<MarketDataRegistry['primaryFor']>,
  ): Promise<Map<string, Bar[]>> {
    const history = new Map<string, Bar[]>();
    if (!adapter?.getBars) {
      this.logger.warn('No adapter can supply bars — candidates start blind');
      return history;
    }

    for (const symbol of symbols) {
      try {
        history.set(
          symbol,
          await adapter.getBars(symbol, '1m', this.config.barHistoryLimit),
        );
      } catch (error) {
        this.logger.warn(
          `Bar fetch failed for ${symbol}: ${(error as Error).message}`,
        );
      }
    }

    return history;
  }

  /** Redis first, so indicators can read the history before the write lands. */
  private async store(bars: readonly Bar[]): Promise<void> {
    for (const candle of bars) {
      await this.state.recordBar(candle);
    }

    await this.db
      .insert(barTable)
      .values(
        bars.map((candle) => ({
          symbol: candle.symbol,
          interval: candle.interval,
          openTime: new Date(candle.openTime),
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          volume: Math.round(candle.volume),
        })),
      )
      .onConflictDoNothing({
        // Backfilled history is authoritative for minutes we were not running,
        // but must never overwrite a bar the bar writer closed from real ticks.
        target: [barTable.symbol, barTable.interval, barTable.openTime],
      });
  }
}
