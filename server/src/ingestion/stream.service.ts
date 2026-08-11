import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import type { Tick } from '@artemis/shared';
import { IngestionConfigProvider } from '@/config/ingestion.config';
import { UniverseConfigProvider } from '@/config/universe.config';
import type { StreamHandle } from '@/market-data/market-data.adapter';
import { MarketDataRegistry } from '@/market-data/market-data.registry';
import { RuleService } from '@/rules/rule.service';
import { SignalService } from '@/signals/signal.service';
import { MarketStateService } from '@/state/market-state.service';
import { UniverseService } from '@/universe/universe.service';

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
  private reconcileTimer?: NodeJS.Timeout;
  private shuttingDown = false;

  /** Last tick time per symbol, so the poller can detect a silent socket. */
  private readonly lastTickAt = new Map<string, number>();

  constructor(
    private readonly registry: MarketDataRegistry,
    private readonly state: MarketStateService,
    private readonly rules: RuleService,
    private readonly signals: SignalService,
    private readonly universe: UniverseService,
    private readonly config: IngestionConfigProvider,
    private readonly universeConfig: UniverseConfigProvider,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.enableWebsocket) {
      this.logger.warn(
        'ENABLE_WEBSOCKET=false — REST polling is the only price source',
      );
      return;
    }
    if (this.universe.streamSymbols().length === 0) {
      this.logger.warn('Universe has no stream symbols — not opening a stream');
      return;
    }
    await this.connect();

    // The universe changes underneath us as candidates are discovered and
    // retired. Diffing the live set against it beats reconnecting: a reconnect
    // would drop ticks for every other symbol just to add one.
    this.reconcileTimer = setInterval(() => {
      void this.reconcile();
    }, this.universeConfig.streamReconcileIntervalSeconds * 1_000);
    this.reconcileTimer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.reconcileTimer) clearInterval(this.reconcileTimer);
    await this.handle?.close();
  }

  /**
   * Brings the socket's subscription set in line with the universe, sending
   * only the difference.
   */
  async reconcile(): Promise<void> {
    if (!this.handle || this.shuttingDown) return;

    try {
      const desired = new Set(this.universe.streamSymbols());
      const live = new Set(this.handle.subscribed());

      const added = [...desired].filter((symbol) => !live.has(symbol));
      const removed = [...live].filter((symbol) => !desired.has(symbol));

      if (added.length === 0 && removed.length === 0) return;

      await this.handle.subscribe(added);
      await this.handle.unsubscribe(removed);

      // Drop staleness history for symbols no longer streamed, so the map does
      // not accumulate an entry per symbol ever discovered.
      for (const symbol of removed) this.lastTickAt.delete(symbol);

      this.logger.log(
        `Stream reconciled: +${added.length} / -${removed.length} ` +
          `(${this.handle.subscribed().length} live)`,
      );
    } catch (error) {
      this.logger.error(`Stream reconcile failed: ${(error as Error).message}`);
    }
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

    // Re-read on every connect: a reconnect after an outage should pick up
    // whatever the universe looks like now, not what it looked like at boot.
    const symbols = [...this.universe.streamSymbols()];

    try {
      this.handle = await adapter.connectStream(symbols, {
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
        `Streaming ${adapter.name} for ${symbols.length} symbol(s)`,
      );
      if (symbols.length >= this.universeConfig.streamMaxSymbols) {
        // Providers enforce their socket cap by silently dropping the excess,
        // so hitting the configured ceiling is worth saying out loud.
        this.logger.warn(
          `Stream is at its ${this.universeConfig.streamMaxSymbols}-symbol ` +
            'ceiling — candidates beyond it are polled instead',
        );
      }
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
