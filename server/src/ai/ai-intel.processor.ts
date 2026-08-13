import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { AiConfigProvider } from '@/config/ai.config';
import {
  AI_INTEL_QUEUE,
  ARTICLE_INTEL_JOB,
  THEME_SCAN_JOB,
  type ArticleIntelJob,
} from '@/queue/queue.constants';
import { ArticleIntelService } from './article-intel.service';
import { ThemeService } from './theme.service';

const THEME_SCAN_INTERVAL_MS = 30 * 60_000;

/**
 * The worker behind everything the AI layer does off the alert path.
 *
 * `concurrency: 1` is the point rather than an oversight: these jobs all draw on
 * one shared token budget and one provider rate limit, so running two at once
 * buys nothing and makes cost bursty. The limiter is a second bound for the same
 * reason `AlertProcessor` has one — a busy news cycle enqueues many jobs at once
 * and the ceiling has to hold regardless.
 */
@Processor(AI_INTEL_QUEUE, {
  concurrency: 1,
  limiter: { max: 20, duration: 60_000 },
})
export class AiIntelProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(AiIntelProcessor.name);

  constructor(
    @InjectQueue(AI_INTEL_QUEUE) private readonly queue: Queue,
    private readonly intel: ArticleIntelService,
    private readonly themes: ThemeService,
    private readonly config: AiConfigProvider,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    if (!this.config.enabled) {
      this.logger.warn(
        'AI layer disabled (AI_ENABLED=false or no OPENAI_API_KEY) — ' +
          'no articles are read and `ai`-tier rules use the template alert',
      );
      // Deliberately does not remove an existing scheduler: turning the layer
      // off should stop work, not mutate state a re-enable would have to rebuild.
      return;
    }

    // Idempotent, like the digest schedulers: re-registering the same id updates
    // it rather than adding a second one, so restarts do not multiply scans.
    await this.queue.upsertJobScheduler(
      'ai-theme-scan-30m',
      { every: THEME_SCAN_INTERVAL_MS },
      { name: THEME_SCAN_JOB },
    );
    this.logger.log('AI layer active; theme scan scheduled every 30 minutes');
  }

  async process(job: Job<ArticleIntelJob | undefined>): Promise<void> {
    if (!this.config.enabled) return;

    switch (job.name) {
      case ARTICLE_INTEL_JOB: {
        const newsIds = job.data?.newsIds ?? [];
        const admitted = await this.intel.read(newsIds);
        if (admitted.length > 0) {
          this.logger.log(`AI admitted: ${admitted.join(', ')}`);
        }
        return;
      }

      case THEME_SCAN_JOB:
        await this.themes.scan();
        return;

      default:
        this.logger.warn(`Unknown ${AI_INTEL_QUEUE} job "${job.name}"`);
    }
  }
}
