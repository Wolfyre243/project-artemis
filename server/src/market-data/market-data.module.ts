import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { FinnhubAdapter } from './finnhub.adapter';
import { MarketDataRegistry } from './market-data.registry';
import { TwelveDataAdapter } from './twelvedata.adapter';

@Module({
  imports: [AppConfigModule],
  providers: [FinnhubAdapter, TwelveDataAdapter, MarketDataRegistry],
  exports: [MarketDataRegistry],
})
export class MarketDataModule {}
