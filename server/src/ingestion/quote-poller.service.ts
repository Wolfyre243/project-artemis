import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { tickSchema, type Quote } from '@artemis/shared';
import { IngestionConfigProvider } from '@/config/ingestion.config';
import type { MarketDataAdapter } from '@/market-data/market-data.adapter';
import { MarketDataRegistry } from '@/market-data/market-data.registry';
import { getSession } from '@/market/market-clock';
import { RuleService } from '@/rules/rule.service';
import { SignalService } from '@/signals/signal.service';
import { MarketStateService } from '@/state/market-state.service';
import { UniverseService } from '@/universe/universe.service';
import { StreamService } from './stream.service';

const INTERVAL_NAME = 'quote-poll';

/**
 * REST price coverage for everything the socket does not carry.
 *
 * This used to be a pure fallback for a handful of watchlist symbols, one
 * request each. It is now the primary price source for the polled tier, which
 * is most of the universe — so it goes through the bulk snapshot endpoint when
 * one is available. 150 symbols becomes two requests rather than 150, which is
 * the difference between the poll fitting inside a free tier and not.
 */
@Injectable()
export class QuotePollerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(QuotePollerService.name);
  private running = false;

  /**
   * Last cumulative daily volume seen per symbol.
   *
   * A quote reports volume *so far today*, not the size of a trade. Recording
   * it directly as tick volume — as this poller used to do with a hardcoded
   * zero, and as using the field naively would do — would make every rolling
   * window sum the whole session repeatedly. The difference between successive
   * polls is the honest answer, and the first poll of a symbol contributes
   * nothing because there is no baseline yet.
   */
  private readonly lastDailyVolume = new Map<string, number>();

  constructor(
    private readonly registry: MarketDataRegistry,
    private readonly state: MarketStateService,
    private readonly rules: RuleService,
    private readonly signals: SignalService,
    private readonly stream: StreamService,
    private readonly universe: UniverseService,
    private readonly config: IngestionConfigProvider,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  onApplicationBootstrap(): void {
    // Registered dynamically rather than with @Interval, because the period is
    // configuration, and decorators only take literals.
    const interval = setInterval(
      () => void this.poll(),
      this.config.quotePollIntervalSeconds * 1_000,
    );
    this.scheduler.addInterval(INTERVAL_NAME, interval);
    this.logger.log(
      `Polling quotes every ${this.config.quotePollIntervalSeconds}s`,
    );
  }

  onModuleDestroy(): void {
    if (this.scheduler.doesExist('interval', INTERVAL_NAME)) {
      this.scheduler.deleteInterval(INTERVAL_NAME);
    }
  }

  async poll(): Promise<void> {
    // Overlap guard: a slow provider must not stack up polls until the rate
    // limiter is saturated with stale requests.
    if (this.running) return;

    const session = getSession();
    if (session === 'closed' && !this.config.evaluateOutsideRegularSession) {
      return;
    }

    const symbols = this.targetSymbols();
    if (symbols.length === 0) return;

    this.running = true;
    try {
      const bulk = this.registry.primaryFor('bulkQuote');
      if (bulk?.getSnapshots) {
        await this.pollBulk(symbols, bulk);
      } else {
        const adapter = this.registry.primaryFor('quote');
        if (!adapter) return;
        for (const symbol of symbols) {
          await this.pollSymbol(symbol, adapter);
        }
      }

      await this.universe.markPriceSeen(symbols);
    } finally {
      this.running = false;
    }
  }

  /**
   * Polled-tier symbols always, plus any streamed symbol the socket has gone
   * quiet on. A healthy socket therefore costs nothing here.
   */
  private targetSymbols(): string[] {
    const now = Date.now();
    const stale = this.universe
      .streamSymbols()
      .filter((symbol) => this.stream.isStale(symbol, now));

    return [...this.universe.pollSymbols(), ...stale];
  }

  private async pollBulk(
    symbols: readonly string[],
    adapter: MarketDataAdapter,
  ): Promise<void> {
    if (!adapter.getSnapshots) return;

    try {
      const quotes = await adapter.getSnapshots(symbols);
      for (const quote of quotes) {
        await this.ingest(quote, adapter.name);
      }

      const missing = symbols.length - quotes.length;
      if (missing > 0) {
        this.logger.debug(`${adapter.name} returned no data for ${missing}`);
      }
    } catch (error) {
      this.logger.warn(`Bulk quote poll failed: ${(error as Error).message}`);
    }
  }

  private async pollSymbol(
    symbol: string,
    adapter: MarketDataAdapter,
  ): Promise<void> {
    try {
      await this.ingest(await adapter.getQuote(symbol), adapter.name);
    } catch (error) {
      this.logger.warn(
        `Quote poll failed for ${symbol}: ${(error as Error).message}`,
      );
    }
  }

  private async ingest(
    quote: Quote,
    source: MarketDataAdapter['name'],
  ): Promise<void> {
    try {
      const tick = tickSchema.parse({
        symbol: quote.symbol,
        price: quote.price,
        volume: this.volumeDelta(quote),
        timestamp: quote.timestamp,
        source,
      });

      await this.state.recordTick(tick);
      const triggered = await this.rules.evaluate(quote.symbol, 'price');
      if (triggered.length > 0) {
        await this.signals.handleTriggers(quote.symbol, 'price', triggered);
      }
    } catch (error) {
      this.logger.warn(
        `Quote ingest failed for ${quote.symbol}: ${(error as Error).message}`,
      );
    }
  }

  /**
   * Volume traded since the previous poll of this symbol.
   *
   * Returns 0 both for the first poll (no baseline) and when the running total
   * has gone *down*, which means the session rolled over — treating that as a
   * huge negative or resetting to the full day's volume would both be wrong.
   */
  private volumeDelta(quote: Quote): number {
    if (quote.volume === null) return 0;

    const previous = this.lastDailyVolume.get(quote.symbol);
    this.lastDailyVolume.set(quote.symbol, quote.volume);

    if (previous === undefined || quote.volume < previous) return 0;
    return quote.volume - previous;
  }
}
