import { Inject, Module, OnModuleDestroy } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { RedisConfigProvider } from '@/config/redis.config';
import Redis from 'ioredis';

export const REDIS_CLIENT_TOKEN = 'REDIS_CLIENT';

const createRedisClient = (redisConfig: RedisConfigProvider) =>
  new Redis(redisConfig.connectionString, {
    // Both settings are required by BullMQ, which shares this connection config.
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });

export type RedisClient = ReturnType<typeof createRedisClient>;

@Module({
  imports: [AppConfigModule],
  providers: [
    {
      provide: REDIS_CLIENT_TOKEN,
      inject: [RedisConfigProvider],
      useFactory: createRedisClient,
    },
  ],
  exports: [REDIS_CLIENT_TOKEN],
})
export class RedisModule implements OnModuleDestroy {
  constructor(
    @Inject(REDIS_CLIENT_TOKEN) private readonly redis: RedisClient,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.redis.quit();
  }
}
