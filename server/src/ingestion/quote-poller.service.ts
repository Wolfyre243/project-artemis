import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { SchedulerRegistry } from '@nestjs/schedule';
import { tickSchema } from '@artemis/shared';
import { IngestionConfigProvider } from '@/config/ingestion.config';
import { SystemConfigProvider } from '@/config/system.config';
import type { MarketDataAdapter } from '@/market-data/market-data.adapter';
import { MarketDataRegistry } from '@/market-data/market-data.registry';
import { getSession } from '@/market/market-clock';
import { RuleService } from '@/rules/rule.service';
import { SignalService } from '@/signals/signal.service';
import { MarketStateService } from '@/state/market-state.service';
import { StreamService } from './stream.service';

const INTERVAL_NAME = 'quote-poll';

/**
 * REST fallback for the price path.
 *
 * It only polls symbols the stream is not currently covering — a socket that is
 * open and delivering makes this a no-op, so the provider's rate limit is spent
 * on symbols that actually need it.
 */
@Injectable()
export class QuotePollerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(QuotePollerService.name);
  private running = false;

  constructor(
    private readonly registry: MarketDataRegistry,
    private readonly state: MarketStateService,
    private readonly rules: RuleService,
    private readonly signals: SignalService,
    private readonly stream: StreamService,
    private readonly system: SystemConfigProvider,
    private readonly config: IngestionConfigProvider,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (this.system.watchlist.length === 0) {
      this.logger.warn('Watchlist is empty — quote polling disabled');
      return;
    }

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

    const adapter = this.registry.primaryFor('quote');
    if (!adapter) return;

    this.running = true;
    try {
      const now = Date.now();
      const symbols = this.system.watchlist.filter((symbol) =>
        this.stream.isStale(symbol, now),
      );

      for (const symbol of symbols) {
        await this.pollSymbol(symbol, adapter);
      }
    } finally {
      this.running = false;
    }
  }

  private async pollSymbol(
    symbol: string,
    adapter: MarketDataAdapter,
  ): Promise<void> {
    try {
      const quote = await adapter.getQuote(symbol);

      // A quote is a snapshot, not a trade: there is no trade size to report.
      // Volume-based rules are therefore unreliable while polling — see
      // docs/algorithms/volume-ratio.md.
      const tick = tickSchema.parse({
        symbol,
        price: quote.price,
        volume: 0,
        timestamp: quote.timestamp,
        source: adapter.name,
      });

      await this.state.recordTick(tick);
      const triggered = await this.rules.evaluate(symbol, 'price');
      if (triggered.length > 0) {
        await this.signals.handleTriggers(symbol, 'price', triggered);
      }
    } catch (error) {
      this.logger.warn(
        `Quote poll failed for ${symbol}: ${(error as Error).message}`,
      );
    }
  }
}
