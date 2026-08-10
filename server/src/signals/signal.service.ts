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
import { computeScore, toBuyRating } from './scoring';
import {
  ALERTS_QUEUE,
  TEMPLATE_ALERT_JOB,
  type TemplateAlertJob,
} from '@/queue/queue.constants';
import type { TriggeredRule } from '@/rules/rule.types';
import { MarketStateService } from '@/state/market-state.service';

export type SignalRow = typeof signalTable.$inferSelect;

/** How far back scoring looks. Beyond a day, decay has made it irrelevant. */
const SCORING_WINDOW_MS = 24 * 60 * 60 * 1_000;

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
    @InjectQueue(ALERTS_QUEUE) private readonly alerts: Queue<TemplateAlertJob>,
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

    // `ai`-tier rules route here too: the Phase 2 digest worker does not exist
    // yet, and dropping the alert would be worse than sending the template.
    await this.alerts.add(
      TEMPLATE_ALERT_JOB,
      { signalId: row.id },
      { jobId: row.id },
    );

    await this.rescore(symbol, now);

    this.logger.log(
      `SIGNAL ${symbol} "${rule.name}" ${result.direction} (${sourcePath})`,
    );
    return row;
  }

  /**
   * Recomputes the ticker's 0-100 score from its recent signals.
   *
   * Reads structured signal rows only — never AI output — which is the
   * code-level form of "AI explains, deterministic rules decide".
   * See `docs/algorithms/scoring.md`.
   */
  private async rescore(symbol: string, now: number): Promise<void> {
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

    const score = computeScore(
      rows.map((row) => ({
        ruleType: row.ruleType,
        direction: row.direction,
        triggeredAt: row.triggeredAt.getTime(),
      })),
      now,
    );
    if (score === null) return;

    await this.db
      .update(tickerTable)
      .set({
        score,
        buyRating: toBuyRating(score),
        lastEvaluatedAt: new Date(now),
      })
      .where(eq(tickerTable.symbol, symbol));
  }
}
