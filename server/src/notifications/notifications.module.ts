import { Module } from '@nestjs/common';
import { TelegrafModule } from 'nestjs-telegraf';
import { AppConfigModule } from '@/config/config.module';
import { TelegramConfigProvider } from '@/config/telegram.config';
import { DatabaseModule } from '@/db/db.module';
import { QueueModule } from '@/queue/queue.module';
import { StateModule } from '@/state/state.module';
import { AlertProcessor } from './alert.processor';
import { DigestProcessor } from './digest.processor';
import { DigestRepository } from './digest.repository';
import { TelegramService } from './telegram.service';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    QueueModule,
    StateModule,
    TelegrafModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [TelegramConfigProvider],
      useFactory: (telegram: TelegramConfigProvider) => ({
        // A placeholder token is safe because `launchOptions: false` means the
        // bot is never launched — Phase 1 only pushes messages out, so no
        // polling or webhook connection is opened and an absent token cannot
        // stop the app from booting.
        token: telegram.botToken ?? 'telegram-disabled',
        launchOptions: false,
      }),
    }),
  ],
  providers: [
    TelegramService,
    DigestRepository,
    AlertProcessor,
    DigestProcessor,
  ],
  // `DigestRepository` is exported so the AI layer renders the *same* window
  // the template fallback would; two implementations of "the last hour" would
  // eventually disagree in front of a reader.
  exports: [TelegramService, DigestRepository],
})
export class NotificationsModule {}
