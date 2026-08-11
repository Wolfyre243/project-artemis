import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

@Injectable()
export class MarketDataConfigProvider {
  public readonly finnhubApiKey: string | undefined;
  public readonly twelvedataApiKey: string | undefined;
  public readonly fmpApiKey: string | undefined;
  public readonly alpacaApiKey: string | undefined;
  public readonly alpacaSecretKey: string | undefined;

  /** Calls per minute each provider's free tier allows. */
  public readonly finnhubRateLimitPerMinute: number;
  public readonly twelvedataRateLimitPerMinute: number;
  public readonly alpacaRateLimitPerMinute: number;
  public readonly fmpRateLimitPerMinute: number;

  public readonly alpacaDataBaseUrl: string;
  /** FMP's free tier is a daily quota; the per-minute bucket cannot see it. */
  public readonly fmpDailyRequestBudget: number;

  public readonly httpTimeoutMs: number;
  public readonly httpMaxRetries: number;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.finnhubApiKey = this.config.get('FINNHUB_API_KEY', { infer: true });
    this.twelvedataApiKey = this.config.get('TWELVEDATA_API_KEY', {
      infer: true,
    });
    this.fmpApiKey = this.config.get('FMP_API_KEY', { infer: true });
    this.alpacaApiKey = this.config.get('ALPACA_API_KEY', { infer: true });
    this.alpacaSecretKey = this.config.get('ALPACA_SECRET_KEY', {
      infer: true,
    });

    this.finnhubRateLimitPerMinute = this.config.get(
      'FINNHUB_RATE_LIMIT_PER_MINUTE',
      { infer: true },
    );
    this.twelvedataRateLimitPerMinute = this.config.get(
      'TWELVEDATA_RATE_LIMIT_PER_MINUTE',
      { infer: true },
    );
    this.alpacaRateLimitPerMinute = this.config.get(
      'ALPACA_RATE_LIMIT_PER_MINUTE',
      { infer: true },
    );
    this.fmpRateLimitPerMinute = this.config.get('FMP_RATE_LIMIT_PER_MINUTE', {
      infer: true,
    });
    this.alpacaDataBaseUrl = this.config.get('ALPACA_DATA_BASE_URL', {
      infer: true,
    });
    this.fmpDailyRequestBudget = this.config.get('FMP_DAILY_REQUEST_BUDGET', {
      infer: true,
    });

    this.httpTimeoutMs = this.config.get('HTTP_TIMEOUT_MS', { infer: true });
    this.httpMaxRetries = this.config.get('HTTP_MAX_RETRIES', { infer: true });
  }
}
