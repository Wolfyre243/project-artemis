import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { desc, eq } from 'drizzle-orm';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  recommendation as recommendationTable,
  rule as ruleTable,
  sector as sectorTable,
  signal as signalTable,
  ticker as tickerTable,
} from '@/db/schema';
import {
  AI_MESSAGE_JOB,
  ALERTS_QUEUE,
  type AiMessageJob,
  type TemplateAlertJob,
} from '@/queue/queue.constants';
import { NotificationConfigProvider } from '@/config/notification.config';
import { MarketStateService } from '@/state/market-state.service';
import { formatAlert } from './alert.formatter';
import { TelegramService } from './telegram.service';

/**
 * Renders and sends the deterministic alert for a signal, and forwards the
 * pre-rendered messages the AI layer produces.
 *
 * `limiter` keeps the worker under Telegram's per-chat ceiling (roughly 20
 * messages a minute to a group); a market-wide move across the watchlist would
 * otherwise get the bot rate-limited exactly when its output matters most.
 *
 * Every outbound message goes through this one worker for that reason. Giving the
 * AI layer its own limiter would let two writers each stay under the ceiling and
 * jointly exceed it, which is how a bot gets throttled at the worst moment.
 */
@Processor(ALERTS_QUEUE, {
  concurrency: 1,
  limiter: { max: 20, duration: 60_000 },
})
export class AlertProcessor extends WorkerHost {
  private readonly logger = new Logger(AlertProcessor.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly telegram: TelegramService,
    private readonly state: MarketStateService,
    private readonly config: NotificationConfigProvider,
  ) {
    super();
  }

  async process(job: Job<TemplateAlertJob | AiMessageJob>): Promise<void> {
    if (job.name === AI_MESSAGE_JOB) {
      const data = job.data as AiMessageJob;
      if (data.symbol && !(await this.mayNotify(data.symbol))) return;

      // Already formatted and escaped by the AI layer; this worker exists only
      // to serialise it behind the shared rate limiter.
      await this.telegram.sendMarkdown(data.text);
      this.logger.log('AI message sent');
      return;
    }

    const { signalId } = job.data as TemplateAlertJob;

    const [row] = await this.db
      .select({
        symbol: signalTable.symbol,
        direction: signalTable.direction,
        sourcePath: signalTable.sourcePath,
        triggeredAt: signalTable.triggeredAt,
        metrics: signalTable.metrics,
        ruleName: ruleTable.name,
        ruleType: ruleTable.type,
        origin: tickerTable.origin,
        sectorSlug: sectorTable.slug,
        score: tickerTable.score,
        buyRating: tickerTable.buyRating,
      })
      .from(signalTable)
      .innerJoin(ruleTable, eq(signalTable.ruleId, ruleTable.id))
      .innerJoin(tickerTable, eq(signalTable.symbol, tickerTable.symbol))
      .leftJoin(sectorTable, eq(tickerTable.sectorId, sectorTable.id))
      .where(eq(signalTable.id, signalId))
      .limit(1);

    if (!row) {
      // Nothing to retry against: the signal is gone, so fail permanently
      // rather than burning the retry budget.
      this.logger.error(`Signal ${signalId} not found`);
      return;
    }

    // Claimed after the row is loaded so a missing signal does not consume the
    // symbol's cooldown, and before the send so the claim and the message
    // cannot come apart.
    if (!(await this.mayNotify(row.symbol))) return;

    await this.telegram.sendMarkdown(
      formatAlert({
        symbol: row.symbol,
        ruleName: row.ruleName,
        ruleType: row.ruleType,
        direction: row.direction,
        sourcePath: row.sourcePath,
        triggeredAt: row.triggeredAt,
        metrics: row.metrics,
        origin: row.origin,
        sectorSlug: row.sectorSlug,
        score: row.score,
        buyRating: row.buyRating,
        discoveryReason:
          row.origin === 'discovered'
            ? await this.discoveryReason(row.symbol)
            : null,
      }),
    );

    this.logger.log(`Alert sent for ${row.symbol} "${row.ruleName}"`);
  }

  /**
   * The global per-symbol floor.
   *
   * Independent of the per-rule cooldown, which cannot see the other rules: one
   * piece of news can trip a percent-move rule, a volume rule and a headline
   * rule inside a minute, clearing three separate cooldowns for what a reader
   * experiences as one event.
   */
  private async mayNotify(symbol: string): Promise<boolean> {
    const claimed = await this.state.claimNotify(
      symbol,
      this.config.symbolCooldownSeconds,
    );
    if (!claimed) {
      this.logger.debug(`${symbol} is inside its notify cooldown, skipping`);
    }
    return claimed;
  }

  /**
   * The most recent scan that admitted this symbol, phrased for a reader.
   *
   * Best-effort: a discovered ticker whose recommendation rows have been
   * cleaned up still gets its alert, just without the provenance line.
   */
  private async discoveryReason(symbol: string): Promise<string | null> {
    const [row] = await this.db
      .select({
        kind: recommendationTable.kind,
        mentionCount: recommendationTable.mentionCount,
        relativeVolume: recommendationTable.relativeVolume,
        percentChange: recommendationTable.percentChange,
      })
      .from(recommendationTable)
      .where(eq(recommendationTable.symbol, symbol))
      .orderBy(desc(recommendationTable.createdAt))
      .limit(1);

    if (!row) return null;

    const detail: string[] = [];
    if (row.mentionCount !== null) detail.push(`${row.mentionCount} mentions`);
    if (row.percentChange !== null) {
      detail.push(`${row.percentChange.toFixed(2)}% move`);
    }
    if (row.relativeVolume !== null) {
      detail.push(`${row.relativeVolume.toFixed(1)}x volume`);
    }

    const label = KIND_LABEL[row.kind] ?? row.kind;
    return detail.length > 0 ? `${label} — ${detail.join(', ')}` : label;
  }
}

/** How each discovery door reads in an alert. */
const KIND_LABEL: Record<string, string> = {
  news_mention: 'news scan',
  mover: 'movers scan',
  most_active: 'volume scan',
  sector_screen: 'sector screen',
};
