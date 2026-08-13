import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { SignalSourcePath } from '@artemis/shared';
import { IngestionConfigProvider } from '@/config/ingestion.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import { rule as ruleTable } from '@/db/schema';
import { isRegularSession } from '@/market/market-clock';
import { MarketStateService } from '@/state/market-state.service';
import { evaluatorFor } from './rule.registry';
import type { RuleContext, RuleDefinition, TriggeredRule } from './rule.types';

/** How often the in-memory rule cache is refreshed from Postgres. */
const RULE_REFRESH_INTERVAL_MS = 60_000;

/** Floor on how often a symbol is evaluated, regardless of tick rate. */
const MIN_EVALUATION_INTERVAL_MS = 1_000;

/**
 * Throttle entries older than this are dropped on the next refresh.
 *
 * Without pruning, the throttle map grows by one entry for every symbol ever
 * evaluated — which, now that discovery evaluates candidates from across the
 * market rather than a fixed watchlist, is unbounded.
 */
const THROTTLE_ENTRY_TTL_MS = 60 * 60 * 1_000;

@Injectable()
export class RuleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RuleService.name);

  private rules: RuleDefinition[] = [];
  private refreshTimer?: NodeJS.Timeout;
  private readonly lastEvaluatedAt = new Map<string, number>();

  /** Widest lookback any active rule asks for, used to size the context. */
  private maxLookbackMinutes = 15;

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly state: MarketStateService,
    private readonly config: IngestionConfigProvider,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.refresh();
    // Rules are tunable in the database without a redeploy, so the cache has to
    // expire; reading them per tick would put Postgres on the hot path.
    this.refreshTimer = setInterval(() => {
      void this.refresh();
    }, RULE_REFRESH_INTERVAL_MS);
    this.refreshTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
  }

  /** Reloads active rules and recomputes the context window they need. */
  async refresh(): Promise<void> {
    try {
      const rows = await this.db
        .select()
        .from(ruleTable)
        .where(eq(ruleTable.isActive, true));

      this.rules = rows.filter((row) => this.isUsable(row));
      this.maxLookbackMinutes = this.rules.reduce((widest, row) => {
        try {
          const entry = evaluatorFor(row.type);
          return Math.max(widest, entry.lookbackMinutes(row.params));
        } catch {
          return widest;
        }
      }, 15);

      this.pruneThrottle();

      this.logger.log(
        `Loaded ${this.rules.length} active rule(s); lookback ${this.maxLookbackMinutes}m`,
      );
    } catch (error) {
      // Keep serving the previous cache rather than going blind on a blip.
      this.logger.error(
        `Rule refresh failed, keeping ${this.rules.length} cached rule(s): ${
          (error as Error).message
        }`,
      );
    }
  }

  get activeRules(): readonly RuleDefinition[] {
    return this.rules;
  }

  /**
   * Forgets throttle entries for symbols that have gone quiet. An entry older
   * than the TTL can only ever pass the throttle, so dropping it changes no
   * behaviour — it just stops the map tracking every symbol discovery has ever
   * looked at.
   */
  private pruneThrottle(now: number = Date.now()): void {
    for (const [symbol, at] of this.lastEvaluatedAt) {
      if (now - at > THROTTLE_ENTRY_TTL_MS) this.lastEvaluatedAt.delete(symbol);
    }
  }

  /**
   * Runs every applicable rule for a symbol.
   *
   * The engine does not care which door the trigger came through — the price
   * and news paths call this identically (`docs/PLAN.md` §4.2). `sourcePath` is
   * recorded on the resulting signal, not branched on here.
   */
  async evaluate(
    symbol: string,
    sourcePath: SignalSourcePath,
    now: number = Date.now(),
  ): Promise<TriggeredRule[]> {
    if (this.rules.length === 0) return [];

    const last = this.lastEvaluatedAt.get(symbol) ?? 0;
    if (now - last < MIN_EVALUATION_INTERVAL_MS) return [];
    this.lastEvaluatedAt.set(symbol, now);

    const regularSession = isRegularSession(new Date(now));
    const applicable = this.rules.filter((row) => {
      const entry = evaluatorFor(row.type);
      if (!entry.requiresRegularSession) return true;
      return regularSession || this.config.evaluateOutsideRegularSession;
    });

    if (applicable.length === 0) return [];

    const context = await this.buildContext(symbol, sourcePath, now);

    return applicable.flatMap((row) => {
      try {
        const result = evaluatorFor(row.type).evaluate(context, row.params);
        return result ? [{ rule: row, result }] : [];
      } catch (error) {
        // A malformed params blob must not stop the other rules from running.
        this.logger.error(
          `Rule "${row.name}" (${row.type}) failed: ${(error as Error).message}`,
        );
        return [];
      }
    });
  }

  /** One Redis read per pass, shared by every rule. */
  private async buildContext(
    symbol: string,
    sourcePath: SignalSourcePath,
    now: number,
  ): Promise<RuleContext> {
    const lookbackMs = this.maxLookbackMinutes * 60_000;
    const barLimit = Math.min(
      this.config.barHistoryLimit,
      Math.ceil(this.maxLookbackMinutes) + 1,
    );

    const [trades, bars, news, latestTick, mentionCount, aiConviction] =
      await Promise.all([
        this.state.getTradeWindow(symbol, lookbackMs, now),
        this.state.getBars(symbol, '1m', barLimit),
        this.state.getNewsWindow(symbol, lookbackMs, now),
        this.state.getLatestTick(symbol),
        this.state.countMentions(symbol, lookbackMs, now),
        this.state.getConviction(symbol),
      ]);

    return {
      symbol,
      now,
      sourcePath,
      trades,
      bars,
      news,
      mentionCount,
      latestPrice: latestTick?.price ?? null,
      aiConviction,
    };
  }

  /**
   * Rejects rows whose params do not parse, once, at load time — so a bad row
   * is reported when it is seeded rather than on every tick thereafter.
   */
  private isUsable(row: RuleDefinition): boolean {
    try {
      evaluatorFor(row.type).lookbackMinutes(row.params);
      return true;
    } catch (error) {
      this.logger.error(
        `Ignoring rule "${row.name}" (${row.type}): invalid params — ${
          (error as Error).message
        }`,
      );
      return false;
    }
  }
}
