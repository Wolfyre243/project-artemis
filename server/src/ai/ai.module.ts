import { Module } from '@nestjs/common';
import { AppConfigModule } from '@/config/config.module';
import { DatabaseModule } from '@/db/db.module';
import { DiscoveryModule } from '@/discovery/discovery.module';
import { NewsModule } from '@/news/news.module';
import { NotificationsModule } from '@/notifications/notifications.module';
import { QueueModule } from '@/queue/queue.module';
import { RedisModule } from '@/redis/redis.module';
import { RulesModule } from '@/rules/rules.module';
import { SignalsModule } from '@/signals/signals.module';
import { StateModule } from '@/state/state.module';
import { UniverseModule } from '@/universe/universe.module';
import { AiAdmissionService } from './ai-admission.service';
import { AiBudgetService } from './ai-budget.service';
import { AiDigestProcessor } from './ai-digest.processor';
import { AiIntelProcessor } from './ai-intel.processor';
import { ArticleIntelService } from './article-intel.service';
import { EventService } from './event.service';
import { llmProviders } from './llm.provider';
import { ThemeService } from './theme.service';
import { TickerRerateService } from './ticker-rerate.service';

/**
 * The Phase 2 AI layer, deliberately isolated (`docs/PLAN.md` §3): nothing else
 * in the server imports from here, so the whole module can be removed or
 * switched off without touching the ingestion, rule or alert paths.
 *
 * The dependency arrows all point inward for the same reason. This module reads
 * `UniverseService`, `RuleService`, `SignalService` and `BackfillService`; none of
 * them know it exists. The one edit outside this directory that the layer needed
 * — the `ai`-tier branch in `SignalService` — routes to a queue rather than to a
 * class, so the coupling is a job name and not an import.
 */
@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    DiscoveryModule,
    NewsModule,
    NotificationsModule,
    QueueModule,
    RedisModule,
    RulesModule,
    SignalsModule,
    StateModule,
    UniverseModule,
  ],
  providers: [
    ...llmProviders,
    AiBudgetService,
    EventService,
    AiAdmissionService,
    ArticleIntelService,
    ThemeService,
    TickerRerateService,
    AiIntelProcessor,
    AiDigestProcessor,
  ],
})
export class AiModule {}
