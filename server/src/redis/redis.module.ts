import { Module } from '@nestjs/common';
// import { RedisService } from './redis.service';
import { AppConfigModule } from '@/config/config.module';
import { RedisConfigProvider } from '@/config/redis.config';
import Redis from 'ioredis';

export const REDIS_CLIENT_TOKEN = 'REDIS_CLIENT';

@Module({
  imports: [AppConfigModule],
  providers: [{
    provide: REDIS_CLIENT_TOKEN,
    inject: [RedisConfigProvider],
    useFactory: async (redisConfig: RedisConfigProvider) => {
      return new Redis(redisConfig.connectionString, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false
      })
    }
  }],
  exports: [REDIS_CLIENT_TOKEN],
})
export class RedisModule {}