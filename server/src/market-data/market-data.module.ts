import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { RedisModule } from '@/redis/redis.module';
import { AlpacaAdapter } from './alpaca.adapter';
import { FinnhubAdapter } from './finnhub.adapter';
import { FmpAdapter } from './fmp.adapter';
import { MarketDataRegistry } from './market-data.registry';
import { TwelveDataAdapter } from './twelvedata.adapter';

@Module({
  // Redis is here for the FMP adapter's daily budget counter, which has to
  // survive restarts to be worth anything.
  imports: [AppConfigModule, RedisModule],
  providers: [
    FinnhubAdapter,
    AlpacaAdapter,
    FmpAdapter,
    TwelveDataAdapter,
    MarketDataRegistry,
  ],
  exports: [MarketDataRegistry],
})
export class MarketDataModule {}
