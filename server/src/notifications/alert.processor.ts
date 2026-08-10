import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { eq } from 'drizzle-orm';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import { rule as ruleTable, signal as signalTable } from '@/db/schema';
import { ALERTS_QUEUE, type TemplateAlertJob } from '@/queue/queue.constants';
import { formatAlert } from './alert.formatter';
import { TelegramService } from './telegram.service';

/**
 * Renders and sends the deterministic alert for a signal.
 *
 * `limiter` keeps the worker under Telegram's per-chat ceiling (roughly 20
 * messages a minute to a group); a market-wide move across the watchlist would
 * otherwise get the bot rate-limited exactly when its output matters most.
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
  ) {
    super();
  }

  async process(job: Job<TemplateAlertJob>): Promise<void> {
    const [row] = await this.db
      .select({
        symbol: signalTable.symbol,
        direction: signalTable.direction,
        sourcePath: signalTable.sourcePath,
        triggeredAt: signalTable.triggeredAt,
        metrics: signalTable.metrics,
        ruleName: ruleTable.name,
        ruleType: ruleTable.type,
      })
      .from(signalTable)
      .innerJoin(ruleTable, eq(signalTable.ruleId, ruleTable.id))
      .where(eq(signalTable.id, job.data.signalId))
      .limit(1);

    if (!row) {
      // Nothing to retry against: the signal is gone, so fail permanently
      // rather than burning the retry budget.
      this.logger.error(`Signal ${job.data.signalId} not found`);
      return;
    }

    await this.telegram.sendMarkdown(
      formatAlert({
        symbol: row.symbol,
        ruleName: row.ruleName,
        ruleType: row.ruleType,
        direction: row.direction,
        sourcePath: row.sourcePath,
        triggeredAt: row.triggeredAt,
        metrics: row.metrics,
      }),
    );

    this.logger.log(`Alert sent for ${row.symbol} "${row.ruleName}"`);
  }
}
