import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { DatabaseModule } from '@/db/db.module';
import { StateModule } from '@/state/state.module';
import { RuleService } from './rule.service';

@Module({
  imports: [AppConfigModule, DatabaseModule, StateModule],
  providers: [RuleService],
  exports: [RuleService],
})
export class RulesModule {}
