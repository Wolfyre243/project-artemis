import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

/** Defaults for the broad-market scan when the env vars are absent. */
const DEFAULT_WINDOW_MINUTES = 60;
const DEFAULT_MENTION_THRESHOLD = 3;

@Injectable()
export class RecommendationConfigProvider {
  public readonly windowMinutes: number;
  public readonly mentionThreshold: number;
  /** Lowercased for case-insensitive matching. Empty disables the check. */
  public readonly keywords: string[];
  /** Same-day percent change a candidate must exceed; null disables the check. */
  public readonly priceSurgeThreshold: number | null;
  public readonly tickerUniversePath: string | undefined;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.windowMinutes =
      this.config.get('BUY_RECOMMENDATION_WINDOW_MINUTES', { infer: true }) ??
      DEFAULT_WINDOW_MINUTES;
    this.mentionThreshold =
      this.config.get('BUY_RECOMMENDATION_MENTION_THRESHOLD', {
        infer: true,
      }) ?? DEFAULT_MENTION_THRESHOLD;

    const rawKeywords = this.config.get('BUY_RECOMMENDATION_KEYWORDS', {
      infer: true,
    });
    this.keywords = rawKeywords
      ? rawKeywords
          .split(',')
          .map((keyword) => keyword.trim().toLowerCase())
          .filter((keyword) => keyword.length > 0)
      : [];

    this.priceSurgeThreshold =
      this.config.get('BUY_RECOMMENDATION_PRICE_SURGE_THRESHOLD', {
        infer: true,
      }) ?? null;

    this.tickerUniversePath = this.config.get('TICKER_UNIVERSE_PATH', {
      infer: true,
    });
  }
}
