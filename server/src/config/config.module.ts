import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { envSchema } from './env.schema';
import { DatabaseConfigProvider } from './database.config';
import { IngestionConfigProvider } from './ingestion.config';
import { MarketDataConfigProvider } from './market-data.config';
import { RecommendationConfigProvider } from './recommendation.config';
import { RedisConfigProvider } from './redis.config';
import { SystemConfigProvider } from './system.config';
import { TelegramConfigProvider } from './telegram.config';

const configProviders = [
  DatabaseConfigProvider,
  RedisConfigProvider,
  TelegramConfigProvider,
  SystemConfigProvider,
  MarketDataConfigProvider,
  IngestionConfigProvider,
  RecommendationConfigProvider,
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
