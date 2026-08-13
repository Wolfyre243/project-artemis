import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { RedisConfigProvider } from '@/config/redis.config';
import {
  AI_DIGEST_QUEUE,
  AI_INTEL_QUEUE,
  ALERTS_QUEUE,
  DIGEST_QUEUE,
} from './queue.constants';

/**
 * Queue plumbing only — no processors live here.
 *
 * Defaults are set once, globally: bounded retries so a provider blip is
 * survivable, and `removeOnComplete`/`removeOnFail` caps so finished jobs do
 * not accumulate in Redis forever.
 */
@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [RedisConfigProvider],
      useFactory: (redisConfig: RedisConfigProvider) => ({
        connection: redisConfig.connectionOptions,
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2_000 },
          removeOnComplete: { count: 500 },
          removeOnFail: { count: 1_000 },
        },
      }),
    }),
    BullModule.registerQueue(
      { name: ALERTS_QUEUE },
      { name: DIGEST_QUEUE },
      { name: AI_DIGEST_QUEUE },
      { name: AI_INTEL_QUEUE },
    ),
  ],
  exports: [BullModule],
})
export class QueueModule {}
