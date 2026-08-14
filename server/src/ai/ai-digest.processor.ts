import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { desc, eq } from 'drizzle-orm';
import type { SignalDirection, SignalMetrics } from '@artemis/shared';
import { AiConfigProvider } from '@/config/ai.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  news as newsTable,
  rule as ruleTable,
  sector as sectorTable,
  signal as signalTable,
  ticker as tickerTable,
  tickerNews as tickerNewsTable,
} from '@/db/schema';
import { formatAiDigest } from '@/notifications/ai.formatter';
import {
  AI_DIGEST_QUEUE,
  AI_MESSAGE_JOB,
  ALERTS_QUEUE,
  DIGEST_JOB,
  DIGEST_QUEUE,
  HOURLY_DIGEST_JOB,
  TEMPLATE_ALERT_JOB,
  WINDOW_DIGEST_JOB,
  type AiDigestJob,
  type AiMessageJob,
  type DigestJob,
  type TemplateAlertJob,
  type WindowDigestJob,
} from '@/queue/queue.constants';
import { MarketStateService } from '@/state/market-state.service';
import { AiBudgetService } from './ai-budget.service';
import { estimateTokens } from './article-intel.filter';
import { renderDigestPrompt, writeDigest } from './chains/digest.chain';
import { EventService } from './event.service';
import { buildEventText } from './event-text';
import { DIGEST_MODEL_TOKEN, type ChatModel } from './llm.provider';
import { WindowDigestService } from './window-digest.service';

/** The signal, joined with the context both alert paths render. */
interface SignalContext {
  symbol: string;
  direction: SignalDirection;
  sourcePath: string;
  triggeredAt: Date;
  metrics: SignalMetrics;
  ruleName: string;
  ruleType: string;
  sectorSlug: string | null;
  score: number | null;
  buyRating: string | null;
}

/** Bars used for the price context. One regular session is 390 minutes. */
const BAR_LOOKBACK = 240;
const MAX_HEADLINES = 3;
/** Roughly the fixed instructions. */
const PROMPT_OVERHEAD = 400;

/**
 * The `ai-digest` consumer `docs/PLAN.md` §4.4 reserved: retrieval-augmented
 * prose for signals whose rule is tagged `ai`.
 *
 * Two properties matter more than the prose itself.
 *
 * **It never loses an alert.** Any failure — a bad key, a timeout, an exhausted
 * budget, a malformed response — enqueues the templated alert for the same
 * signal instead. `PLAN.md` §3 requires that explicitly, and it is the reason
 * `ai` tier was safe to leave falling back to the template through Phase 1.
 *
 * **It is concurrency-limited.** A market-wide move trips `ai`-tier rules across
 * many symbols at once; without the limiter that is a burst of LLM calls at the
 * exact moment cost control matters most.
 */
@Processor(AI_DIGEST_QUEUE, {
  concurrency: 1,
  limiter: { max: 10, duration: 60_000 },
})
export class AiDigestProcessor extends WorkerHost {
  private readonly logger = new Logger(AiDigestProcessor.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    @Inject(DIGEST_MODEL_TOKEN) private readonly model: ChatModel,
    @InjectQueue(ALERTS_QUEUE)
    private readonly alerts: Queue<TemplateAlertJob | AiMessageJob>,
    private readonly state: MarketStateService,
    private readonly events: EventService,
    private readonly budget: AiBudgetService,
    private readonly windowDigests: WindowDigestService,
    @InjectQueue(DIGEST_QUEUE) private readonly digests: Queue<DigestJob>,
    private readonly config: AiConfigProvider,
  ) {
    super();
  }

  async process(job: Job<AiDigestJob | WindowDigestJob>): Promise<void> {
    if (job.name === WINDOW_DIGEST_JOB) {
      await this.sendWindowDigest(job.data as WindowDigestJob);
      return;
    }

    const { signalId } = job.data as AiDigestJob;

    const row = await this.loadSignal(signalId);
    if (!row) {
      // Nothing to retry against and nothing to fall back to.
      this.logger.error(`Signal ${signalId} not found`);
      return;
    }

    try {
      await this.sendDigest(signalId, row);
    } catch (error) {
      this.logger.warn(
        `AI digest failed for ${row.symbol}, sending template instead: ${(error as Error).message}`,
      );
      await this.alerts.add(
        TEMPLATE_ALERT_JOB,
        { signalId },
        { jobId: `fallback-${signalId}` },
      );
    }
  }

  /**
   * The AI-written periodic digest, with the same never-drop contract.
   *
   * On any failure the window goes back to `DigestProcessor` with `force`, so
   * it renders deterministically rather than being lost. A digest that only
   * arrives when the LLM is healthy is not a digest.
   */
  private async sendWindowDigest(job: WindowDigestJob): Promise<void> {
    try {
      await this.windowDigests.send(job);
    } catch (error) {
      this.logger.warn(
        `AI ${job.kind} digest failed, sending the template instead: ${(error as Error).message}`,
      );
      await this.digests.add(
        job.kind === 'hourly' ? HOURLY_DIGEST_JOB : DIGEST_JOB,
        { force: true },
        { attempts: 1 },
      );
    }
  }

  private async sendDigest(
    signalId: string,
    row: SignalContext,
  ): Promise<void> {
    const [bars, headlines] = await Promise.all([
      this.state.getBars(row.symbol, '1m', BAR_LOOKBACK),
      this.recentHeadlines(row.symbol),
    ]);

    const eventText = buildEventText({
      symbol: row.symbol,
      ruleName: row.ruleName,
      ruleType: row.ruleType,
      direction: row.direction,
      sourcePath: row.sourcePath,
      triggeredAt: row.triggeredAt,
      metrics: row.metrics,
      bars,
      headlines,
      sectorSlug: row.sectorSlug,
    });

    // One embedding, used twice: to retrieve precedents now and to store this
    // event afterwards. Embedding the same text a second time would be paying
    // twice for an identical vector.
    const embedding = await this.events.embed(eventText);
    const precedents = await this.events.similar(row.symbol, embedding);

    const estimate =
      estimateTokens(renderDigestPrompt(eventText, precedents)) +
      PROMPT_OVERHEAD;

    const digest = await this.budget.spend(
      `digest ${row.symbol}`,
      estimate,
      async () => {
        const { digest, tokens } = await writeDigest(
          this.model,
          eventText,
          precedents,
        );
        return { result: digest, tokens };
      },
    );

    await this.alerts.add(AI_MESSAGE_JOB, {
      symbol: row.symbol,
      text: formatAiDigest({
        symbol: row.symbol,
        ruleName: row.ruleName,
        direction: row.direction,
        score: row.score,
        buyRating: row.buyRating,
        digest,
        precedentCount: precedents.length,
      }),
    });

    // Written last and on the success path only. The corpus is what future
    // digests retrieve from, so a failed generation must not leave a memory of
    // an event that was never explained.
    //
    // Swallowed separately from everything above it: this runs *after* the
    // message has already been queued, so letting it reach the caller's catch
    // would send a template alert for a signal the reader has already had a
    // digest about.
    try {
      await this.events.record(
        {
          kind: 'signal_digest',
          symbol: row.symbol,
          summary: digest,
          model: this.config.digestModel,
          signalId,
          occurredAt: row.triggeredAt,
        },
        embedding,
      );
    } catch (error) {
      this.logger.warn(
        `Digest sent but not remembered for ${row.symbol}: ${(error as Error).message}`,
      );
    }

    this.logger.log(
      `AI digest sent for ${row.symbol} "${row.ruleName}" ` +
        `(${precedents.length} precedent(s))`,
    );
  }

  /** The same join `AlertProcessor` uses, so both paths render the same facts. */
  private async loadSignal(signalId: string): Promise<SignalContext | null> {
    const [row] = await this.db
      .select({
        symbol: signalTable.symbol,
        direction: signalTable.direction,
        sourcePath: signalTable.sourcePath,
        triggeredAt: signalTable.triggeredAt,
        metrics: signalTable.metrics,
        ruleName: ruleTable.name,
        ruleType: ruleTable.type,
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

    return row ?? null;
  }

  private async recentHeadlines(symbol: string) {
    return this.db
      .select({
        headline: newsTable.headline,
        publishedAt: newsTable.publishedAt,
      })
      .from(tickerNewsTable)
      .innerJoin(newsTable, eq(tickerNewsTable.newsId, newsTable.id))
      .where(eq(tickerNewsTable.symbol, symbol))
      .orderBy(desc(newsTable.publishedAt))
      .limit(MAX_HEADLINES);
  }
}
