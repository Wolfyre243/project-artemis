import { Module } from '@nestjs/common';
import { TelegrafModule } from 'nestjs-telegraf';
import { AppConfigModule } from '@/config/config.module';
import { TelegramConfigProvider } from '@/config/telegram.config';
import { DatabaseModule } from '@/db/db.module';
import { QueueModule } from '@/queue/queue.module';
import { AlertProcessor } from './alert.processor';
import { DigestProcessor } from './digest.processor';
import { TelegramService } from './telegram.service';

@Module({
  imports: [
    AppConfigModule,
    DatabaseModule,
    QueueModule,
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
  providers: [TelegramService, AlertProcessor, DigestProcessor],
  exports: [TelegramService],
})
export class NotificationsModule {}
