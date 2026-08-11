import { Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  barSchema,
  newsArticleSchema,
  quoteSchema,
  screenerCandidateSchema,
  type Bar,
  type BarInterval,
  type MarketDataSource,
  type NewsArticle,
  type Quote,
  type ScreenerCandidate,
} from '@artemis/shared';
import { MarketDataConfigProvider } from '@/config/market-data.config';
import { buildUrl, fetchJson } from './http.util';
import {
  AdapterCapabilities,
  MarketDataAdapter,
  UnsupportedCapabilityError,
} from './market-data.adapter';
import { TokenBucket } from './rate-limiter';

/**
 * Symbols per multi-symbol request. Alpaca accepts more, but the URL is a
 * query string and a few hundred tickers pushes it past what proxies reliably
 * forward.
 */
export const ALPACA_BULK_CHUNK_SIZE = 100;

/** How many movers/most-actives to ask for. Both endpoints cap at 100. */
const SCREENER_TOP = 50;

/** Alpaca's own ceiling on `limit` for the multi-symbol bars endpoint. */
const ALPACA_MAX_BARS_PER_PAGE = 10_000;

/** Our interval enum in Alpaca's timeframe vocabulary. */
const TIMEFRAME_PARAM: Record<BarInterval, string> = {
  '1m': '1Min',
  '5m': '5Min',
  '1d': '1Day',
};

const moverSchema = z.object({
  symbol: z.string(),
  price: z.number(),
  change: z.number().optional(),
  percent_change: z.number().optional(),
});

const moversResponseSchema = z.object({
  gainers: z.array(moverSchema).default([]),
  losers: z.array(moverSchema).default([]),
});

const mostActiveResponseSchema = z.object({
  most_actives: z
    .array(
      z.object({
        symbol: z.string(),
        volume: z.number().optional(),
        trade_count: z.number().optional(),
      }),
    )
    .default([]),
});

/** One OHLCV row. `t` is RFC-3339. */
const alpacaBarSchema = z.object({
  t: z.string(),
  o: z.number(),
  h: z.number(),
  l: z.number(),
  c: z.number(),
  v: z.number(),
});

const barsResponseSchema = z.object({
  bars: z.record(z.string(), z.array(alpacaBarSchema)).nullable().default({}),
  next_page_token: z.string().nullable().optional(),
});

const snapshotSchema = z.object({
  latestTrade: z.object({ p: z.number(), t: z.string() }).optional(),
  dailyBar: z
    .object({
      o: z.number(),
      h: z.number(),
      l: z.number(),
      c: z.number(),
      v: z.number(),
      t: z.string(),
    })
    .optional(),
  prevDailyBar: z.object({ c: z.number() }).optional(),
});

const snapshotsResponseSchema = z.record(z.string(), snapshotSchema.nullable());

const newsResponseSchema = z.object({
  news: z
    .array(
      z.object({
        id: z.number(),
        headline: z.string(),
        summary: z.string().optional(),
        url: z.string().nullable().optional(),
        source: z.string().optional(),
        created_at: z.string(),
        updated_at: z.string().optional(),
        symbols: z.array(z.string()).default([]),
      }),
    )
    .default([]),
});

/**
 * Alpaca. The discovery workhorse: it is the only enabled provider with both
 * ranked screener lists and genuinely multi-symbol quote/bar endpoints, which
 * is what makes tracking a few hundred symbols possible inside a free tier.
 *
 * Its free data feed is IEX-only, so volumes and last prices are a fraction of
 * the consolidated tape and will not match Finnhub's. That is acceptable
 * because every rule fed from here is relative (a ratio, a percent change, a
 * rank) rather than absolute — but it is the reason this adapter is not
 * preferred for the watchlist's primary quotes.
 */
@Injectable()
export class AlpacaAdapter implements MarketDataAdapter {
  readonly name: MarketDataSource = 'alpaca';

  readonly capabilities: AdapterCapabilities = {
    // Alpaca does have a trade socket, but Finnhub already owns the stream
    // capability and running two live feeds would double-count ticks.
    stream: false,
    quote: true,
    companyNews: false,
    generalNews: true,
    bars: true,
    screener: true,
    profile: false,
    // No sector data on this API at all; FMP owns that capability.
    sectorPerformance: false,
    bulkQuote: true,
    bulkBars: true,
  };

  private readonly logger = new Logger(AlpacaAdapter.name);
  private readonly limiter: TokenBucket;

  constructor(private readonly config: MarketDataConfigProvider) {
    this.limiter = new TokenBucket(config.alpacaRateLimitPerMinute, 60_000);
  }

  isEnabled(): boolean {
    return Boolean(this.config.alpacaApiKey && this.config.alpacaSecretKey);
  }

  async getQuote(symbol: string): Promise<Quote> {
    const [quote] = await this.getSnapshots([symbol]);
    if (!quote) throw new Error(`Alpaca returned no snapshot for ${symbol}`);
    return quote;
  }

  /**
   * Quotes for many symbols in one request. Symbols Alpaca has no snapshot for
   * are dropped rather than returned as zeroes, so the caller can tell "no
   * data" from "no movement".
   */
  async getSnapshots(symbols: readonly string[]): Promise<Quote[]> {
    if (symbols.length === 0) return [];

    const quotes: Quote[] = [];

    for (const chunk of chunked(symbols, ALPACA_BULK_CHUNK_SIZE)) {
      const payload = await this.get('v2/stocks/snapshots', {
        symbols: chunk.join(','),
      });
      const raw = snapshotsResponseSchema.parse(payload);

      for (const [symbol, snapshot] of Object.entries(raw)) {
        const quote = this.toQuote(symbol, snapshot);
        if (quote) quotes.push(quote);
      }
    }

    return quotes;
  }

  async getBars(
    symbol: string,
    interval: BarInterval,
    limit: number,
  ): Promise<Bar[]> {
    const bulk = await this.getBarsBulk([symbol], interval, limit);
    return bulk.get(symbol) ?? [];
  }

  /**
   * Bars for many symbols in one request. This is what lets a freshly
   * discovered candidate be evaluated immediately instead of sitting blind
   * until it has accumulated its own history — RSI(14) alone needs 15 closes.
   */
  async getBarsBulk(
    symbols: readonly string[],
    interval: BarInterval,
    limit: number,
  ): Promise<Map<string, Bar[]>> {
    const result = new Map<string, Bar[]>();
    if (symbols.length === 0) return result;

    for (const chunk of chunked(symbols, ALPACA_BULK_CHUNK_SIZE)) {
      // `limit` is counted across every symbol in the request, not per symbol.
      // Asking for one symbol's worth would return a full window for the first
      // symbol alphabetically and nothing for the rest, so the whole chunk has
      // to be paid for — and paged through, because one page cannot hold it.
      const wanted = Math.min(limit * chunk.length, ALPACA_MAX_BARS_PER_PAGE);
      let pageToken: string | undefined;

      do {
        const payload = await this.get('v2/stocks/bars', {
          symbols: chunk.join(','),
          timeframe: TIMEFRAME_PARAM[interval],
          limit: wanted,
          adjustment: 'raw',
          sort: 'asc',
          page_token: pageToken,
        });

        const raw = barsResponseSchema.parse(payload);

        for (const [symbol, bars] of Object.entries(raw.bars ?? {})) {
          const parsed = bars.flatMap((bar) =>
            this.toBar(symbol, interval, bar),
          );
          result.set(symbol, [...(result.get(symbol) ?? []), ...parsed]);
        }

        pageToken = raw.next_page_token ?? undefined;
        // Stop once every symbol has a full window; paging further would spend
        // requests re-fetching history the caller has already asked for.
      } while (pageToken && !isSatisfied(result, chunk, limit));
    }

    // Oldest first from `sort=asc`; keep the most recent `limit` per symbol so
    // callers get a bounded window regardless of how many pages it took.
    for (const [symbol, bars] of result) {
      result.set(symbol, bars.slice(-limit));
    }

    return result;
  }

  private toBar(
    symbol: string,
    interval: BarInterval,
    bar: z.infer<typeof alpacaBarSchema>,
  ): Bar[] {
    const parsed = barSchema.safeParse({
      symbol,
      interval,
      openTime: Date.parse(bar.t),
      open: bar.o,
      high: bar.h,
      low: bar.l,
      close: bar.c,
      volume: bar.v,
      source: this.name,
    });

    if (!parsed.success) {
      this.logger.warn(`Discarded malformed bar for ${symbol}`);
      return [];
    }
    return [parsed.data];
  }

  /**
   * Today's biggest gainers and losers, merged into one list. Direction is not
   * dropped — it survives in `percentChange`'s sign, and a large fall is as
   * much a discovery signal as a large rise.
   */
  async getMovers(): Promise<ScreenerCandidate[]> {
    const payload = await this.get('v1beta1/screener/stocks/movers', {
      top: SCREENER_TOP,
    });
    const raw = moversResponseSchema.parse(payload);

    return [...raw.gainers, ...raw.losers].flatMap((mover) =>
      this.toCandidate({
        symbol: mover.symbol,
        price: mover.price,
        percentChange: mover.percent_change ?? null,
      }),
    );
  }

  /** Today's highest-volume symbols. */
  async getMostActive(): Promise<ScreenerCandidate[]> {
    const payload = await this.get('v1beta1/screener/stocks/most-actives', {
      by: 'volume',
      top: SCREENER_TOP,
    });
    const raw = mostActiveResponseSchema.parse(payload);

    return raw.most_actives.flatMap((entry) =>
      this.toCandidate({
        symbol: entry.symbol,
        volume: entry.volume ?? null,
      }),
    );
  }

  async getGeneralNews(): Promise<NewsArticle[]> {
    const payload = await this.get('v1beta1/news', { limit: 50, sort: 'desc' });
    const raw = newsResponseSchema.parse(payload);

    return raw.news.flatMap((article) => {
      const parsed = newsArticleSchema.safeParse({
        externalId: `${this.name}:${article.id}`,
        headline: article.headline,
        summary: article.summary ?? null,
        url: article.url ?? null,
        publisher: article.source ?? 'unknown',
        provider: this.name,
        publishedAt: Date.parse(article.created_at),
        // No per-article sentiment on this endpoint. Null rather than invented.
        sentimentScore: null,
        symbols: article.symbols.filter((symbol) => symbol.length <= 10),
      });

      if (!parsed.success) {
        this.logger.warn(`Discarded malformed article ${article.id}`);
        return [];
      }
      return [parsed.data];
    });
  }

  getCompanyNews(): Promise<NewsArticle[]> {
    return Promise.reject(
      new UnsupportedCapabilityError(this.name, 'companyNews'),
    );
  }

  /**
   * A snapshot without a last trade is a symbol Alpaca knows of but has no
   * data for — halted, delisted, or simply absent from the IEX feed. Returning
   * null drops it rather than fabricating a price.
   */
  private toQuote(
    symbol: string,
    snapshot: z.infer<typeof snapshotSchema> | null,
  ): Quote | null {
    const price = snapshot?.latestTrade?.p ?? snapshot?.dailyBar?.c;
    if (!snapshot || price === undefined) return null;

    const previousClose = snapshot.prevDailyBar?.c ?? null;
    const percentChange =
      previousClose && previousClose > 0
        ? ((price - previousClose) / previousClose) * 100
        : null;

    const parsed = quoteSchema.safeParse({
      symbol,
      price,
      open: snapshot.dailyBar?.o ?? null,
      high: snapshot.dailyBar?.h ?? null,
      low: snapshot.dailyBar?.l ?? null,
      previousClose,
      percentChange,
      // Real volume, unlike Finnhub's quote payload, which omits it entirely.
      volume: snapshot.dailyBar?.v ?? null,
      timestamp: Date.parse(
        snapshot.latestTrade?.t ?? snapshot.dailyBar?.t ?? '',
      ),
      source: this.name,
    });

    if (!parsed.success) {
      this.logger.warn(`Discarded malformed snapshot for ${symbol}`);
      return null;
    }
    return parsed.data;
  }

  private toCandidate(
    fields: Partial<ScreenerCandidate> & { symbol: string },
  ): ScreenerCandidate[] {
    const parsed = screenerCandidateSchema.safeParse({
      ...fields,
      source: this.name,
    });

    if (!parsed.success) {
      this.logger.warn(`Discarded malformed candidate ${fields.symbol}`);
      return [];
    }
    return [parsed.data];
  }

  private async get(
    path: string,
    params: Record<string, string | number | undefined>,
  ): Promise<unknown> {
    const { alpacaApiKey, alpacaSecretKey } = this.config;
    if (!alpacaApiKey || !alpacaSecretKey) {
      throw new Error('AlpacaAdapter used without ALPACA_API_KEY/SECRET');
    }

    await this.limiter.acquire();

    // Alpaca authenticates by header, not query string, so the key never ends
    // up in a logged URL.
    return fetchJson(buildUrl(this.config.alpacaDataBaseUrl, path, params), {
      timeoutMs: this.config.httpTimeoutMs,
      maxRetries: this.config.httpMaxRetries,
      headers: {
        'APCA-API-KEY-ID': alpacaApiKey,
        'APCA-API-SECRET-KEY': alpacaSecretKey,
      },
    });
  }
}

/** True once every symbol in the chunk has as much history as was asked for. */
function isSatisfied(
  result: ReadonlyMap<string, Bar[]>,
  chunk: readonly string[],
  limit: number,
): boolean {
  return chunk.every((symbol) => (result.get(symbol)?.length ?? 0) >= limit);
}

/** Splits a list into fixed-size chunks, the last one possibly shorter. */
function chunked<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}
