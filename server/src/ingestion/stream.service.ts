import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import type { Tick } from '@artemis/shared';
import { IngestionConfigProvider } from '@/config/ingestion.config';
import { SystemConfigProvider } from '@/config/system.config';
import type { StreamHandle } from '@/market-data/market-data.adapter';
import { MarketDataRegistry } from '@/market-data/market-data.registry';
import { RuleService } from '@/rules/rule.service';
import { SignalService } from '@/signals/signal.service';
import { MarketStateService } from '@/state/market-state.service';

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 60_000;

/**
 * The live price path.
 *
 * Per `docs/PLAN.md` §4.1 this is the hot path: normalize the tick, write it to
 * Redis, evaluate rules. No Postgres write and no outbound network call happens
 * here — bar persistence is the bar writer's job, on its own timer.
 */
@Injectable()
export class StreamService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(StreamService.name);

  private handle?: StreamHandle;
  private reconnectTimer?: NodeJS.Timeout;
  private reconnectAttempts = 0;
  private shuttingDown = false;

  /** Last tick time per symbol, so the poller can detect a silent socket. */
  private readonly lastTickAt = new Map<string, number>();

  constructor(
    private readonly registry: MarketDataRegistry,
    private readonly state: MarketStateService,
    private readonly rules: RuleService,
    private readonly signals: SignalService,
    private readonly system: SystemConfigProvider,
    private readonly config: IngestionConfigProvider,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.enableWebsocket) {
      this.logger.warn(
        'ENABLE_WEBSOCKET=false — REST polling is the only price source',
      );
      return;
    }
    if (this.system.watchlist.length === 0) {
      this.logger.warn('Watchlist is empty — not opening a stream');
      return;
    }
    await this.connect();
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    await this.handle?.close();
  }

  /** Milliseconds since the last tick for a symbol, or null if none yet. */
  msSinceLastTick(symbol: string, now: number = Date.now()): number | null {
    const last = this.lastTickAt.get(symbol);
    return last === undefined ? null : now - last;
  }

  /** True when the stream is not currently a trustworthy source for a symbol. */
  isStale(symbol: string, now: number = Date.now()): boolean {
    if (!this.config.enableWebsocket || !this.handle) return true;
    const elapsed = this.msSinceLastTick(symbol, now);
    if (elapsed === null) return true;
    return elapsed > this.config.tickStalenessSeconds * 1_000;
  }

  private async connect(): Promise<void> {
    const adapter = this.registry.primaryFor('stream');
    if (!adapter?.connectStream) {
      this.logger.warn('No enabled adapter supports streaming');
      return;
    }

    try {
      this.handle = await adapter.connectStream(this.system.watchlist, {
        onTick: (tick) => this.onTick(tick),
        onError: (error) => this.logger.error(`Stream error: ${error.message}`),
        onClose: ({ code, reason }) => {
          this.logger.warn(`Stream closed (${code}) ${reason}`.trim());
          this.handle = undefined;
          this.scheduleReconnect();
        },
      });

      this.reconnectAttempts = 0;
      this.logger.log(
        `Streaming ${adapter.name} for ${this.system.watchlist.join(', ')}`,
      );
    } catch (error) {
      this.logger.error(`Stream connect failed: ${(error as Error).message}`);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.shuttingDown) return;

    // Exponential backoff with jitter: a provider-side outage reconnects every
    // client at once otherwise, and the retry storm prolongs the outage.
    const base = Math.min(
      RECONNECT_BASE_MS * 2 ** this.reconnectAttempts,
      RECONNECT_MAX_MS,
    );
    const delay = base + Math.random() * base * 0.25;
    this.reconnectAttempts += 1;

    this.logger.warn(`Reconnecting in ${Math.round(delay / 1_000)}s`);
    this.reconnectTimer = setTimeout(() => {
      void this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  /**
   * Synchronous by necessity — this runs inside the socket's message handler.
   * The async work is fired off and its errors are logged; awaiting here would
   * apply backpressure to the socket and drop ticks.
   */
  private onTick(tick: Tick): void {
    this.lastTickAt.set(tick.symbol, Date.now());
    void this.process(tick);
  }

  private async process(tick: Tick): Promise<void> {
    try {
      await this.state.recordTick(tick);
      const triggered = await this.rules.evaluate(tick.symbol, 'price');
      if (triggered.length > 0) {
        await this.signals.handleTriggers(tick.symbol, 'price', triggered);
      }
    } catch (error) {
      this.logger.error(
        `Tick processing failed for ${tick.symbol}: ${(error as Error).message}`,
      );
    }
  }
}
