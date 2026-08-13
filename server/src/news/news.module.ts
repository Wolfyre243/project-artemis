import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { DatabaseModule } from '@/db/db.module';
import { MarketDataModule } from '@/market-data/market-data.module';
import { QueueModule } from '@/queue/queue.module';
import { RulesModule } from '@/rules/rules.module';
import { SignalsModule } from '@/signals/signals.module';
import { StateModule } from '@/state/state.module';
import { UniverseModule } from '@/universe/universe.module';
import { NewsPollerService } from './news-poller.service';
import { NewsService } from './news.service';
import { RecommendationService } from './recommendation.service';
import { TickerUniverseService } from './ticker-universe.service';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    MarketDataModule,
    QueueModule,
    RulesModule,
    SignalsModule,
    StateModule,
    UniverseModule,
  ],
  providers: [
    TickerUniverseService,
    NewsService,
    RecommendationService,
    NewsPollerService,
  ],
  exports: [NewsService, RecommendationService, TickerUniverseService],
})
export class NewsModule {}
