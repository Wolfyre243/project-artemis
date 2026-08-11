import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

/**
 * Bounds on how many symbols Artemis tracks, and how often that set is
 * recalculated.
 *
 * These are the levers that keep a growing universe inside free-tier
 * allowances: `streamMaxSymbols` against the provider's socket cap, and
 * `pollMaxSymbols` against the request budget of the bulk snapshot endpoint.
 */
@Injectable()
export class UniverseConfigProvider {
  public readonly streamMaxSymbols: number;
  public readonly pollMaxSymbols: number;
  public readonly refreshIntervalSeconds: number;
  public readonly streamReconcileIntervalSeconds: number;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.streamMaxSymbols = this.config.get('STREAM_MAX_SYMBOLS', {
      infer: true,
    });
    this.pollMaxSymbols = this.config.get('POLL_MAX_SYMBOLS', { infer: true });
    this.refreshIntervalSeconds = this.config.get(
      'UNIVERSE_REFRESH_INTERVAL_SECONDS',
      { infer: true },
    );
    this.streamReconcileIntervalSeconds = this.config.get(
      'STREAM_RECONCILE_INTERVAL_SECONDS',
      { infer: true },
    );
  }
}
