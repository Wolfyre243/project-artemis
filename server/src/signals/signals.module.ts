import { Module } from '@nestjs/common';
import { DatabaseModule } from '@/db/db.module';
import { QueueModule } from '@/queue/queue.module';
import { StateModule } from '@/state/state.module';
import { SignalService } from './signal.service';

@Module({
  imports: [DatabaseModule, StateModule, QueueModule],
  providers: [SignalService],
  exports: [SignalService],
})
export class SignalsModule {}
