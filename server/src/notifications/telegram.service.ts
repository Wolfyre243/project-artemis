import { Injectable, Logger } from '@nestjs/common';
import { InjectBot } from 'nestjs-telegraf';
import { Telegraf } from 'telegraf';
import { TelegramConfigProvider } from '@/config/telegram.config';

/**
 * Send-only Telegram gateway.
 *
 * When no bot token or channel is configured the service logs the message
 * instead of sending it — the app must boot and run its whole pipeline without
 * Telegram credentials, otherwise local development requires a live bot.
 */
@Injectable()
export class TelegramService {
  private readonly logger = new Logger(TelegramService.name);

  constructor(
    @InjectBot() private readonly bot: Telegraf,
    private readonly config: TelegramConfigProvider,
  ) {}

  get enabled(): boolean {
    return this.config.enabled;
  }

  async sendMarkdown(text: string): Promise<void> {
    if (!this.config.enabled || !this.config.channelId) {
      this.logger.warn(`Telegram disabled — message not sent:\n${text}`);
      return;
    }

    await this.bot.telegram.sendMessage(this.config.channelId, text, {
      parse_mode: 'MarkdownV2',
      link_preview_options: { is_disabled: true },
    });
  }
}
