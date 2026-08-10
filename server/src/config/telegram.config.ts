import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class TelegramConfigProvider {
  public readonly botToken: string | undefined;
  public readonly channelId: string | undefined;
  public readonly enabled: boolean;

  constructor(private readonly config: ConfigService) {
    this.botToken = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    this.channelId = this.config.get<string>('TELEGRAM_CHANNEL_ID');
    this.enabled = Boolean(this.botToken && this.channelId);
  }
}
