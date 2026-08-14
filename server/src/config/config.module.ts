import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { envSchema } from './env.schema';
import { AiConfigProvider } from './ai.config';
import { DatabaseConfigProvider } from './database.config';
import { DiscoveryConfigProvider } from './discovery.config';
import { IngestionConfigProvider } from './ingestion.config';
import { MarketDataConfigProvider } from './market-data.config';
import { NotificationConfigProvider } from './notification.config';
import { RecommendationConfigProvider } from './recommendation.config';
import { RedisConfigProvider } from './redis.config';
import { SystemConfigProvider } from './system.config';
import { TelegramConfigProvider } from './telegram.config';
import { UniverseConfigProvider } from './universe.config';

const configProviders = [
  DatabaseConfigProvider,
  RedisConfigProvider,
  TelegramConfigProvider,
  SystemConfigProvider,
  MarketDataConfigProvider,
  IngestionConfigProvider,
  NotificationConfigProvider,
  RecommendationConfigProvider,
  UniverseConfigProvider,
  DiscoveryConfigProvider,
  AiConfigProvider,
];

@Global()
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
      validate: (raw) => envSchema.parse(raw),
    }),
  ],
  providers: configProviders,
  exports: configProviders,
})
export class AppConfigModule {}
