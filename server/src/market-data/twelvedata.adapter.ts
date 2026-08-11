import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  barSchema,
  quoteSchema,
  type Bar,
  type BarInterval,
  type MarketDataSource,
  type NewsArticle,
  type Quote,
} from '@artemis/shared';
import { MarketDataConfigProvider } from '@/config/market-data.config';
import { buildUrl, fetchJson } from './http.util';
import {
  AdapterCapabilities,
  MarketDataAdapter,
  UnsupportedCapabilityError,
} from './market-data.adapter';
import { TokenBucket } from './rate-limiter';

const REST_BASE_URL = 'https://api.twelvedata.com';

/**
 * Bars come back as `YYYY-MM-DD HH:mm:ss` (or just `YYYY-MM-DD` for daily), in
 * whatever timezone was requested. We request UTC, so appending `Z` is exact.
 */
function parseUtcDatetime(datetime: string): number {
  const normalized = datetime.includes(' ')
    ? `${datetime.replace(' ', 'T')}Z`
    : `${datetime}T00:00:00Z`;
  return Date.parse(normalized);
}

/** Twelve Data's bar sizes, keyed by our interval enum. */
const INTERVAL_PARAM: Record<BarInterval, string> = {
  '1m': '1min',
  '5m': '5min',
  '1d': '1day',
};

/** Numbers arrive as strings on this API. */
const numericString = z
  .string()
  .transform((value) => Number(value))
  .pipe(z.number());

const optionalNumericString = z
  .union([z.string(), z.null()])
  .transform((value) => (value === null || value === '' ? null : Number(value)))
  .pipe(z.number().nullable());

const twelveDataQuoteSchema = z.object({
  symbol: z.string(),
  open: optionalNumericString.optional(),
  high: optionalNumericString.optional(),
  low: optionalNumericString.optional(),
  close: numericString,
  previous_close: optionalNumericString.optional(),
  percent_change: optionalNumericString.optional(),
  volume: optionalNumericString.optional(),
  timestamp: z.number(),
});

const twelveDataTimeSeriesSchema = z.object({
  values: z.array(
    z.object({
      datetime: z.string(),
      open: numericString,
      high: numericString,
      low: numericString,
      close: numericString,
      volume: optionalNumericString.optional(),
    }),
  ),
});

/** Errors come back as HTTP 200 with a `status: "error"` body. */
const twelveDataErrorSchema = z.object({
  status: z.literal('error'),
  code: z.number().optional(),
  message: z.string(),
});

@Injectable()
export class TwelveDataAdapter implements MarketDataAdapter {
  readonly name: MarketDataSource = 'twelvedata';

  readonly capabilities: AdapterCapabilities = {
    // The free tier has no WebSocket and no news product; the registry skips
    // this adapter for those capabilities rather than calling and failing.
    stream: false,
    quote: true,
    companyNews: false,
    generalNews: false,
    bars: true,
    screener: false,
    profile: false,
    sectorPerformance: false,
    // 8 credits/min makes a multi-symbol request pointless here: the credit
    // cost scales with the symbol count, so it buys latency, not headroom.
    bulkQuote: false,
    bulkBars: false,
  };

  private readonly logger = new Logger(TwelveDataAdapter.name);
  private readonly limiter: TokenBucket;

  constructor(private readonly config: MarketDataConfigProvider) {
    this.limiter = new TokenBucket(config.twelvedataRateLimitPerMinute, 60_000);
  }

  isEnabled(): boolean {
    return Boolean(this.config.twelvedataApiKey);
  }

  async getQuote(symbol: string): Promise<Quote> {
    const payload = await this.get('quote', { symbol });
    const raw = twelveDataQuoteSchema.parse(payload);

    return quoteSchema.parse({
      symbol: raw.symbol,
      price: raw.close,
      open: raw.open ?? null,
      high: raw.high ?? null,
      low: raw.low ?? null,
      previousClose: raw.previous_close ?? null,
      percentChange: raw.percent_change ?? null,
      volume: raw.volume ?? null,
      timestamp: raw.timestamp * 1_000,
      source: this.name,
    });
  }

  async getBars(
    symbol: string,
    interval: BarInterval,
    limit: number,
  ): Promise<Bar[]> {
    const payload = await this.get('time_series', {
      symbol,
      interval: INTERVAL_PARAM[interval],
      outputsize: limit,
      // Ask for UTC so the returned wall-clock strings can be parsed without
      // guessing an offset — a hardcoded -05:00 would be an hour out all summer.
      timezone: 'UTC',
    });

    const raw = twelveDataTimeSeriesSchema.parse(payload);

    // The API returns newest first; downstream indicators expect oldest first.
    return raw.values
      .map((value) =>
        barSchema.parse({
          symbol,
          interval,
          openTime: parseUtcDatetime(value.datetime),
          open: value.open,
          high: value.high,
          low: value.low,
          close: value.close,
          volume: value.volume ?? 0,
          source: this.name,
        }),
      )
      .reverse();
  }

  getCompanyNews(): Promise<NewsArticle[]> {
    return Promise.reject(
      new UnsupportedCapabilityError(this.name, 'companyNews'),
    );
  }

  getGeneralNews(): Promise<NewsArticle[]> {
    return Promise.reject(
      new UnsupportedCapabilityError(this.name, 'generalNews'),
    );
  }

  private async get(
    path: string,
    params: Record<string, string | number | undefined>,
  ): Promise<unknown> {
    if (!this.config.twelvedataApiKey) {
      throw new Error('TwelveDataAdapter used without TWELVEDATA_API_KEY');
    }

    await this.limiter.acquire();

    const payload = await fetchJson(
      buildUrl(REST_BASE_URL, path, {
        ...params,
        apikey: this.config.twelvedataApiKey,
      }),
      {
        timeoutMs: this.config.httpTimeoutMs,
        maxRetries: this.config.httpMaxRetries,
      },
    );

    // Turn the 200-with-error-body convention into a real rejection, otherwise
    // the Zod parse downstream reports a confusing shape mismatch instead.
    const error = twelveDataErrorSchema.safeParse(payload);
    if (error.success) {
      this.logger.warn(`Twelve Data error ${error.data.code ?? ''}`.trim());
      throw new Error(`Twelve Data: ${error.data.message}`);
    }

    return payload;
  }
}
