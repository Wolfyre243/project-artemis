import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { DatabaseModule } from '@/db/db.module';
import { SectorModule } from '@/discovery/sector.module';
import { QueueModule } from '@/queue/queue.module';
import { StateModule } from '@/state/state.module';
import { SignalService } from './signal.service';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    StateModule,
    QueueModule,
    SectorModule,
  ],
  providers: [SignalService],
  exports: [SignalService],
})
export class SignalsModule {}
