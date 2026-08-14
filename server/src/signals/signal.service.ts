import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { and, eq, gte } from 'drizzle-orm';
import type { SignalSourcePath } from '@artemis/shared';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  rule as ruleTable,
  signal as signalTable,
  ticker as tickerTable,
} from '@/db/schema';
import { AiConfigProvider } from '@/config/ai.config';
import { DiscoveryConfigProvider } from '@/config/discovery.config';
import { NotificationConfigProvider } from '@/config/notification.config';
import { SectorService } from '@/discovery/sector.service';
import { sectorRelativeScore } from '@/discovery/discovery.filter';
import { computeScore, toBuyRating } from './scoring';
import {
  AI_DIGEST_JOB,
  AI_DIGEST_QUEUE,
  ALERTS_QUEUE,
  TEMPLATE_ALERT_JOB,
  type AiDigestJob,
  type TemplateAlertJob,
} from '@/queue/queue.constants';
import type { RuleDefinition, TriggeredRule } from '@/rules/rule.types';
import { MarketStateService } from '@/state/market-state.service';

export type SignalRow = typeof signalTable.$inferSelect;

/** How far back scoring looks. Beyond a day, decay has made it irrelevant. */
const SCORING_WINDOW_MS = 24 * 60 * 60 * 1_000;

/**
 * Bars used to measure the symbol's own move for sector comparison. A full
 * regular session is 390 minutes, so this covers most of one without depending
 * on history the Redis window may not be holding.
 */
const SCORING_BAR_LOOKBACK = 240;

/**
 * The dedup/cooldown gate (`docs/PLAN.md` §4.3).
 *
 * Everything that fires goes through here, from either ingestion path, in this
 * order: claim the cooldown, write the durable row, enqueue the alert. The send
 * is never awaited from the caller's hot path.
 */
@Injectable()
export class SignalService {
  private readonly logger = new Logger(SignalService.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly state: MarketStateService,
    private readonly sectors: SectorService,
    private readonly discovery: DiscoveryConfigProvider,
    private readonly ai: AiConfigProvider,
    private readonly notifications: NotificationConfigProvider,
    @InjectQueue(ALERTS_QUEUE) private readonly alerts: Queue<TemplateAlertJob>,
    @InjectQueue(AI_DIGEST_QUEUE) private readonly aiDigest: Queue<AiDigestJob>,
  ) {}

  /** Puts a batch of triggers through the gate, in order. */
  async handleTriggers(
    symbol: string,
    sourcePath: SignalSourcePath,
    triggers: readonly TriggeredRule[],
  ): Promise<SignalRow[]> {
    const recorded: SignalRow[] = [];

    for (const trigger of triggers) {
      const row = await this.handleTrigger(symbol, sourcePath, trigger);
      if (row) recorded.push(row);
    }

    return recorded;
  }

  /**
   * @returns the persisted signal, or null when the cooldown suppressed it.
   */
  async handleTrigger(
    symbol: string,
    sourcePath: SignalSourcePath,
    trigger: TriggeredRule,
    now: number = Date.now(),
  ): Promise<SignalRow | null> {
    const { rule, result } = trigger;
    const cooldownMs = rule.cooldownSeconds * 1_000;
    // The bucket makes the key stable for the whole cooldown period, so the
    // durable row records exactly which window it claimed.
    const bucket = Math.floor(now / cooldownMs);
    const dedupKey = `${symbol}:${rule.id}:${bucket}`;

    const claimed = await this.state.claimCooldown(
      symbol,
      rule.id,
      rule.cooldownSeconds,
    );
    if (!claimed) {
      this.logger.debug(
        `Suppressed "${rule.name}" for ${symbol}: cooldown active`,
      );
      return null;
    }

    const [row] = await this.db
      .insert(signalTable)
      .values({
        symbol,
        ruleId: rule.id,
        triggeredAt: new Date(now),
        direction: result.direction,
        sourcePath,
        metrics: result.metrics,
        dedupKey,
      })
      .returning();

    if (!row) {
      this.logger.error(`Signal insert returned no row for ${symbol}`);
      return null;
    }

    // Rescore before the alert decision, not after: the gate below reads the
    // score, and a stale one would judge this signal on the evidence that
    // existed before it.
    const score = await this.rescore(symbol, now);

    if (await this.shouldAlert(symbol, score)) {
      await this.dispatchAlert(rule.tier, row.id);
    }

    this.logger.log(
      `SIGNAL ${symbol} "${rule.name}" ${result.direction} (${sourcePath})`,
    );
    return row;
  }

  /**
   * Routes an alert to the worker its rule tier calls for.
   *
   * `ai`-tier rules go to the RAG digest worker when the AI layer is switched on,
   * and to the template otherwise — so `AI_ENABLED=false`, or an absent API key,
   * restores the Phase 1 behaviour exactly rather than queueing work nothing
   * consumes.
   *
   * `attempts: 1` deliberately overrides the global `attempts: 3`
   * (`queue.module.ts`). The digest worker already falls back to the template on
   * any failure, so retrying the LLM twice more only spends money to reach the
   * same fallback later.
   *
   * Under the default `ALERT_TEMPLATE_MODE=digest`, a `template`-tier signal
   * enqueues nothing at all. Nothing is lost by that: the row is already
   * written, the score is already updated, and the digest reads both. The
   * cooldown gate is keyed per (symbol, rule) and cannot see the other rules,
   * so five rules tripping on one symbol used to be five messages about one
   * event.
   */
  private async dispatchAlert(
    tier: RuleDefinition['tier'],
    signalId: string,
  ): Promise<void> {
    if (tier === 'ai' && this.ai.enabled) {
      await this.aiDigest.add(
        AI_DIGEST_JOB,
        { signalId },
        { jobId: signalId, attempts: 1 },
      );
      return;
    }

    if (this.notifications.templateMode === 'digest') return;

    await this.alerts.add(
      TEMPLATE_ALERT_JOB,
      { signalId },
      { jobId: signalId },
    );
  }

  /**
   * Whether a persisted signal also becomes a Telegram alert.
   *
   * The signal row is written unconditionally — durable truth is never gated
   * (`docs/PLAN.md` §4.5), and the decision engine and backtester must see
   * every trigger. Only the notification is filtered.
   *
   * Watchlist symbols always alert: the user asked for them by name. Symbols
   * Artemis found on its own have to earn it, because the discovery scans
   * evaluate a few hundred candidates rather than five and every one of them
   * tripping a rule into the channel would make the channel useless. A
   * suppressed signal still surfaces in the five-minute and hourly digests, so
   * nothing is lost — it just is not a standalone ping.
   */
  private async shouldAlert(
    symbol: string,
    score: number | null,
  ): Promise<boolean> {
    const [row] = await this.db
      .select({ origin: tickerTable.origin })
      .from(tickerTable)
      .where(eq(tickerTable.symbol, symbol))
      .limit(1);

    // An unknown symbol is not a discovered one; fall back to alerting rather
    // than silently swallowing a signal for a ticker row that went missing.
    if (row?.origin !== 'discovered') return true;

    if (score === null || score < this.discovery.alertScoreThreshold) {
      this.logger.debug(
        `Held alert for discovered ${symbol}: score ${score?.toFixed(1) ?? 'n/a'} ` +
          `below ${this.discovery.alertScoreThreshold}`,
      );
      return false;
    }

    return true;
  }

  /**
   * Recomputes the ticker's 0-100 score from its recent signals.
   *
   * Reads structured signal rows only — never AI output — which is the
   * code-level form of "AI explains, deterministic rules decide".
   * See `docs/algorithms/scoring.md`.
   *
   * @returns the new score, or null when there was nothing to score.
   */
  private async rescore(symbol: string, now: number): Promise<number | null> {
    const since = new Date(now - SCORING_WINDOW_MS);

    const rows = await this.db
      .select({
        ruleType: ruleTable.type,
        direction: signalTable.direction,
        triggeredAt: signalTable.triggeredAt,
      })
      .from(signalTable)
      .innerJoin(ruleTable, eq(signalTable.ruleId, ruleTable.id))
      .where(
        and(
          eq(signalTable.symbol, symbol),
          gte(signalTable.triggeredAt, since),
        ),
      );

    const scorable = rows.map((row) => ({
      ruleType: row.ruleType,
      direction: row.direction,
      triggeredAt: row.triggeredAt.getTime(),
    }));

    const context = await this.sectorContext(symbol);
    const score = computeScore(scorable, now, context ?? undefined);
    if (score === null) return null;

    await this.db
      .update(tickerTable)
      .set({
        score,
        sectorRelativeScore: sectorRelativeScore(
          context?.symbolAbsMove ?? 0,
          context?.sectorMedianAbsMove ?? null,
        ),
        buyRating: toBuyRating(score),
        lastEvaluatedAt: new Date(now),
      })
      .where(eq(tickerTable.symbol, symbol));

    return score;
  }

  /**
   * How this symbol's recent move compares with its sector's.
   *
   * Both halves are computed from data already at hand — the symbol's move
   * from the Redis bar window, the sector's median from the last discovery
   * snapshot — so scoring stays free of network calls. Returns null whenever
   * either half is unknown, and `computeScore` then behaves exactly as it did
   * before sector context existed rather than scoring against a guess.
   */
  private async sectorContext(symbol: string): Promise<{
    sectorMedianAbsMove: number | null;
    symbolAbsMove: number | null;
  } | null> {
    try {
      const [row] = await this.db
        .select({ sectorId: tickerTable.sectorId })
        .from(tickerTable)
        .where(eq(tickerTable.symbol, symbol))
        .limit(1);

      const slug = this.sectors.slugForId(row?.sectorId ?? null);
      if (!slug) return null;

      const stats = await this.sectors.latestStats();
      const median = stats.get(slug)?.medianAbsPercentChange ?? null;
      if (median === null) return null;

      return {
        sectorMedianAbsMove: median,
        symbolAbsMove: await this.absMoveFromBars(symbol),
      };
    } catch (error) {
      // Sector context is an enhancement, never a prerequisite: a failure here
      // must not stop a signal from being scored at all.
      this.logger.warn(
        `Sector context unavailable for ${symbol}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /** Absolute percent change across the bar history Redis is holding. */
  private async absMoveFromBars(symbol: string): Promise<number | null> {
    const bars = await this.state.getBars(symbol, '1m', SCORING_BAR_LOOKBACK);
    const first = bars[0];
    const last = bars[bars.length - 1];

    if (!first || !last || first.open <= 0) return null;
    return Math.abs(((last.close - first.open) / first.open) * 100);
  }
}
