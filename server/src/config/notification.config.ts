import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

/**
 * How much of what Artemis notices arrives as its own Telegram message.
 *
 * Separate from `TelegramConfigProvider`, which is about credentials and
 * whether the channel exists at all. This is about volume: nothing here can
 * suppress a `signal` row or keep something out of a digest, only decide
 * whether it also earns an individual message.
 */
@Injectable()
export class NotificationConfigProvider {
  /** `digest` routes template-tier signals to the digests only. */
  public readonly templateMode: 'digest' | 'individual';
  /** A floor under all symbol-scoped traffic, across every rule and AI path. */
  public readonly symbolCooldownSeconds: number;
  public readonly digestIntervalMinutes: number;
  public readonly digestMaxMoves: number;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.templateMode = this.config.get('ALERT_TEMPLATE_MODE', { infer: true });
    this.symbolCooldownSeconds = this.config.get(
      'NOTIFY_SYMBOL_COOLDOWN_SECONDS',
      { infer: true },
    );
    this.digestIntervalMinutes = this.config.get('DIGEST_INTERVAL_MINUTES', {
      infer: true,
    });
    this.digestMaxMoves = this.config.get('DIGEST_MAX_MOVES', { infer: true });
  }
}
