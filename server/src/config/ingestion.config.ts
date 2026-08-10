import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

@Injectable()
export class IngestionConfigProvider {
  /** When false, the REST quote poller is the only price source. */
  public readonly enableWebsocket: boolean;
  public readonly quotePollIntervalSeconds: number;
  public readonly newsPollIntervalSeconds: number;
  /**
   * How long the stream may go silent before the poller treats itself as the
   * price source. Guards against a socket that is open but not delivering.
   */
  public readonly tickStalenessSeconds: number;
  /** When false, price rules only evaluate during the regular session. */
  public readonly evaluateOutsideRegularSession: boolean;

  /** Redis rolling-window retention. */
  public readonly tradeWindowSeconds: number;
  public readonly newsWindowSeconds: number;
  public readonly mentionWindowSeconds: number;
  public readonly barHistoryLimit: number;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.enableWebsocket = this.config.get('ENABLE_WEBSOCKET', { infer: true });
    this.quotePollIntervalSeconds = this.config.get(
      'QUOTE_POLL_INTERVAL_SECONDS',
      { infer: true },
    );
    this.newsPollIntervalSeconds = this.config.get(
      'NEWS_POLL_INTERVAL_SECONDS',
      { infer: true },
    );
    this.tickStalenessSeconds = this.config.get('TICK_STALENESS_SECONDS', {
      infer: true,
    });
    this.evaluateOutsideRegularSession = this.config.get(
      'EVALUATE_OUTSIDE_REGULAR_SESSION',
      { infer: true },
    );

    this.tradeWindowSeconds = this.config.get('STATE_TRADE_WINDOW_SECONDS', {
      infer: true,
    });
    this.newsWindowSeconds = this.config.get('STATE_NEWS_WINDOW_SECONDS', {
      infer: true,
    });
    this.mentionWindowSeconds = this.config.get(
      'STATE_MENTION_WINDOW_SECONDS',
      {
        infer: true,
      },
    );
    this.barHistoryLimit = this.config.get('STATE_BAR_HISTORY_LIMIT', {
      infer: true,
    });
  }
}
