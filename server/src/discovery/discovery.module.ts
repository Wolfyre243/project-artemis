import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { DatabaseModule } from '@/db/db.module';
import { MarketDataModule } from '@/market-data/market-data.module';
import { RulesModule } from '@/rules/rules.module';
import { SignalsModule } from '@/signals/signals.module';
import { RedisModule } from '@/redis/redis.module';
import { StateModule } from '@/state/state.module';
import { UniverseModule } from '@/universe/universe.module';
import { BackfillService } from './backfill.service';
import { DiscoveryService } from './discovery.service';
import { ProfileService } from './profile.service';
import { SectorModule } from './sector.module';

/** The market-wide hunt for stocks outside the watchlist. */
@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    MarketDataModule,
    RedisModule,
    RulesModule,
    SectorModule,
    SignalsModule,
    StateModule,
    UniverseModule,
  ],
  providers: [ProfileService, BackfillService, DiscoveryService],
  // The AI layer admits tickers of its own and needs the same bar backfill the
  // deterministic funnel runs before rules are evaluated.
  exports: [BackfillService],
})
export class DiscoveryModule {}
