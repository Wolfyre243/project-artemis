import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { RedisModule } from '@/redis/redis.module';
import { MarketStateService } from './market-state.service';

@Module({
  imports: [AppConfigModule, RedisModule],
  providers: [MarketStateService],
  exports: [MarketStateService],
})
export class StateModule {}
