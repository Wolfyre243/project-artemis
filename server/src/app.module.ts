import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppConfigModule } from './config/config.module';
import { DatabaseModule } from './db/db.module';
import { IngestionModule } from './ingestion/ingestion.module';
import { MarketDataModule } from './market-data/market-data.module';
import { NewsModule } from './news/news.module';
import { NotificationsModule } from './notifications/notifications.module';
import { QueueModule } from './queue/queue.module';
import { RedisModule } from './redis/redis.module';
import { RulesModule } from './rules/rules.module';
import { SignalsModule } from './signals/signals.module';
import { StateModule } from './state/state.module';
import { UniverseModule } from './universe/universe.module';
import { DiscoveryModule } from './discovery/discovery.module';
import { AiModule } from './ai/ai.module';

@Module({
  imports: [
    AppConfigModule,
    ScheduleModule.forRoot(),
    DatabaseModule,
    RedisModule,
    MarketDataModule,
    StateModule,
    RulesModule,
    QueueModule,
    SignalsModule,
    NotificationsModule,
    UniverseModule,
    IngestionModule,
    NewsModule,
    DiscoveryModule,
    AiModule,
  ],
  controllers: [AppController],
  providers: [],
})
export class AppModule {}
