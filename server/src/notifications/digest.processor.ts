import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { AiConfigProvider } from '@/config/ai.config';
import { NotificationConfigProvider } from '@/config/notification.config';
import {
  AI_DIGEST_QUEUE,
  DIGEST_JOB,
  DIGEST_QUEUE,
  HOURLY_DIGEST_JOB,
  WINDOW_DIGEST_JOB,
  type DigestJob,
  type WindowDigestJob,
} from '@/queue/queue.constants';
import { DigestRepository } from './digest.repository';
import { formatFiveMinuteDigest, formatHourlyDigest } from './digest.formatter';
import { TelegramService } from './telegram.service';

const ONE_HOUR_MS = 60 * 60_000;

/** The scheduler the 5-minute digest used to run on, removed at bootstrap. */
const LEGACY_INTERVAL_SCHEDULER = 'digest-every-5m';
const HOURLY_SCHEDULER = 'digest-every-1h';

/** How many headlines each template digest shows. */
const INTERVAL_HEADLINES = 5;
const HOURLY_HEADLINES = 8;

/**
 * Periodic summaries so the channel stays informative between individual
 * alerts (`docs/PLAN.md` §3).
 *
 * This worker owns *gathering* the window. Rendering it is either the AI
 * layer's job or, when AI is off or has failed, the deterministic formatters
 * below. The AI path is reached by queue name rather than by an import, so the
 * AI module stays one-directional.
 *
 * Both digests are repeatable queue jobs rather than plain crons, so they
 * inherit the queue's retry and concurrency behaviour, and they share one queue
 * because BullMQ binds a worker to a queue, not to a job name.
 */
@Processor(DIGEST_QUEUE, { concurrency: 1 })
export class DigestProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(DigestProcessor.name);

  constructor(
    private readonly repository: DigestRepository,
    private readonly telegram: TelegramService,
    private readonly config: NotificationConfigProvider,
    private readonly ai: AiConfigProvider,
    @InjectQueue(DIGEST_QUEUE) private readonly queue: Queue<DigestJob>,
    @InjectQueue(AI_DIGEST_QUEUE)
    private readonly aiDigest: Queue<WindowDigestJob>,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    const intervalMs = this.config.digestIntervalMinutes * 60_000;

    // A repeatable scheduler lives in Redis, not in this code: changing the
    // cadence adds a second scheduler rather than moving the first, so the old
    // one has to be removed by name or the retired 5-minute digest keeps
    // firing after the deploy.
    await this.queue.removeJobScheduler(LEGACY_INTERVAL_SCHEDULER);

    // Idempotent: re-registering the same scheduler id updates it rather than
    // creating a second one, so restarts do not multiply the digests.
    await this.queue.upsertJobScheduler(
      `digest-every-${this.config.digestIntervalMinutes}m`,
      { every: intervalMs },
      { name: DIGEST_JOB },
    );
    await this.queue.upsertJobScheduler(
      HOURLY_SCHEDULER,
      { every: ONE_HOUR_MS },
      { name: HOURLY_DIGEST_JOB },
    );

    this.logger.log(
      `Digests scheduled: every ${this.config.digestIntervalMinutes} minutes and hourly`,
    );
  }

  async process(job: Job<DigestJob>): Promise<void> {
    const hourly = job.name === HOURLY_DIGEST_JOB;
    const windowMs = hourly
      ? ONE_HOUR_MS
      : this.config.digestIntervalMinutes * 60_000;
    const until = new Date();
    const since = new Date(until.getTime() - windowMs);

    // `force` is how the AI worker asks for the template render after its own
    // attempt failed. Without it the two would hand the window back and forth.
    if (this.ai.enabled && !job.data?.force) {
      await this.aiDigest.add(
        WINDOW_DIGEST_JOB,
        {
          kind: hourly ? 'hourly' : 'interval',
          since: since.getTime(),
          until: until.getTime(),
        },
        { attempts: 1 },
      );
      return;
    }

    if (hourly) await this.sendHourly(since);
    else await this.sendInterval(since);
  }

  private async sendInterval(since: Date): Promise<void> {
    const [signals, recommendations, headlines, articleCount] =
      await Promise.all([
        this.repository.recentSignals(since),
        this.repository.recentRecommendations(since),
        this.repository.recentHeadlines(since, INTERVAL_HEADLINES),
        this.repository.countArticles(since),
      ]);

    const message = formatFiveMinuteDigest({
      signals,
      recommendations,
      headlines,
      articleCount,
    });
    if (!message) return;

    await this.telegram.sendMarkdown(message);
    this.logger.log(
      `Digest sent: ${signals.length} signal(s), ${recommendations.length} candidate(s), ${articleCount} article(s), ${headlines.length} headline(s)`,
    );
  }

  private async sendHourly(since: Date): Promise<void> {
    const [moves, headlines, signals, recommendations, articleCount] =
      await Promise.all([
        this.repository.priceMoves(since),
        this.repository.recentHeadlines(since, HOURLY_HEADLINES),
        this.repository.recentSignals(since),
        this.repository.recentRecommendations(since),
        this.repository.countArticles(since),
      ]);

    const message = formatHourlyDigest({
      moves,
      headlines,
      signalCount: signals.length,
      recommendations,
      articleCount,
      maxMoves: this.config.digestMaxMoves,
    });
    if (!message) return;

    await this.telegram.sendMarkdown(message);
    this.logger.log(
      `Hourly digest sent: ${moves.length} mover(s), ${headlines.length} headline(s), ${signals.length} signal(s)`,
    );
  }
}
