import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { DatabaseModule } from '@/db/db.module';
import { MarketDataModule } from '@/market-data/market-data.module';
import { RulesModule } from '@/rules/rules.module';
import { SignalsModule } from '@/signals/signals.module';
import { StateModule } from '@/state/state.module';
import { BarWriterService } from './bar-writer.service';
import { QuotePollerService } from './quote-poller.service';
import { StreamService } from './stream.service';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    MarketDataModule,
    RulesModule,
    SignalsModule,
    StateModule,
  ],
  providers: [StreamService, QuotePollerService, BarWriterService],
  exports: [StreamService],
})
export class IngestionModule {}
