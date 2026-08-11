import { Injectable, Logger } from '@nestjs/common';
import { WebSocket } from 'ws';
import { z } from 'zod';
import {
  newsArticleSchema,
  quoteSchema,
  tickSchema,
  type MarketDataSource,
  type NewsArticle,
  type Quote,
} from '@artemis/shared';
import { MarketDataConfigProvider } from '@/config/market-data.config';
import { buildUrl, fetchJson } from './http.util';
import {
  AdapterCapabilities,
  MarketDataAdapter,
  StreamHandle,
  StreamHandlers,
  UnsupportedCapabilityError,
} from './market-data.adapter';
import { TokenBucket } from './rate-limiter';

const REST_BASE_URL = 'https://finnhub.io/api/v1';
const WS_BASE_URL = 'wss://ws.finnhub.io';

/** `GET /quote` — `t` is epoch seconds, `dp` is same-day percent change. */
const finnhubQuoteSchema = z.object({
  c: z.number(),
  d: z.number().nullable().optional(),
  dp: z.number().nullable().optional(),
  h: z.number().nullable().optional(),
  l: z.number().nullable().optional(),
  o: z.number().nullable().optional(),
  pc: z.number().nullable().optional(),
  t: z.number(),
});

/** `GET /company-news` and `GET /news` share this shape. */
const finnhubArticleSchema = z.object({
  id: z.number(),
  category: z.string().optional(),
  datetime: z.number(),
  headline: z.string(),
  summary: z.string().optional(),
  source: z.string().optional(),
  url: z.string().optional(),
  /** Comma-delimited symbols, frequently empty on general news. */
  related: z.string().optional(),
});

const finnhubArticleListSchema = z.array(finnhubArticleSchema);

/** Trade messages carry a batch; the socket also emits `ping` frames. */
const finnhubStreamMessageSchema = z.object({
  type: z.string(),
  data: z
    .array(
      z.object({
        s: z.string(),
        p: z.number(),
        t: z.number(),
        v: z.number().optional(),
      }),
    )
    .optional(),
});

@Injectable()
export class FinnhubAdapter implements MarketDataAdapter {
  readonly name: MarketDataSource = 'finnhub';

  readonly capabilities: AdapterCapabilities = {
    stream: true,
    quote: true,
    companyNews: true,
    generalNews: true,
    bars: false, // /stock/candle is premium-only on the free tier.
    // No screener, no profile endpoint on the free tier, and /quote is one
    // symbol per call — discovery relies on Alpaca and FMP for all of these.
    screener: false,
    profile: false,
    sectorPerformance: false,
    bulkQuote: false,
    bulkBars: false,
  };

  private readonly logger = new Logger(FinnhubAdapter.name);
  private readonly limiter: TokenBucket;

  constructor(private readonly config: MarketDataConfigProvider) {
    this.limiter = new TokenBucket(config.finnhubRateLimitPerMinute, 60_000);
  }

  isEnabled(): boolean {
    return Boolean(this.config.finnhubApiKey);
  }

  async getQuote(symbol: string): Promise<Quote> {
    const payload = await this.get('quote', { symbol });
    const raw = finnhubQuoteSchema.parse(payload);

    return quoteSchema.parse({
      symbol,
      price: raw.c,
      open: raw.o ?? null,
      high: raw.h ?? null,
      low: raw.l ?? null,
      previousClose: raw.pc ?? null,
      percentChange: raw.dp ?? null,
      volume: null, // Not part of the quote payload.
      timestamp: raw.t * 1_000,
      source: this.name,
    });
  }

  async getCompanyNews(
    symbol: string,
    from: Date,
    to: Date,
  ): Promise<NewsArticle[]> {
    const payload = await this.get('company-news', {
      symbol,
      from: toIsoDate(from),
      to: toIsoDate(to),
    });

    return this.toArticles(payload, [symbol]);
  }

  async getGeneralNews(): Promise<NewsArticle[]> {
    const payload = await this.get('news', { category: 'general' });
    return this.toArticles(payload, []);
  }

  async connectStream(
    symbols: string[],
    handlers: StreamHandlers,
  ): Promise<StreamHandle> {
    const token = this.config.finnhubApiKey;
    if (!token) throw new UnsupportedCapabilityError(this.name, 'stream');

    const socket = new WebSocket(`${WS_BASE_URL}?token=${token}`);

    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', (error: Error) => reject(error));
    });

    // Tracked rather than derived from the constructor argument: the universe
    // changes while the socket is open, so `close()` must unsubscribe what is
    // actually live, not what was live at connect time.
    const live = new Set<string>();

    const send = (type: 'subscribe' | 'unsubscribe', symbol: string): void => {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify({ type, symbol }));
    };

    const subscribe = async (next: readonly string[]): Promise<void> => {
      for (const symbol of next) {
        if (live.has(symbol)) continue;
        send('subscribe', symbol);
        live.add(symbol);
      }
      await Promise.resolve();
    };

    const unsubscribe = async (gone: readonly string[]): Promise<void> => {
      for (const symbol of gone) {
        if (!live.delete(symbol)) continue;
        send('unsubscribe', symbol);
      }
      await Promise.resolve();
    };

    await subscribe(symbols);
    this.logger.log(`Subscribed to ${live.size} symbol(s)`);

    socket.on('message', (raw: Buffer) => {
      this.handleMessage(raw, handlers);
    });
    socket.on('error', (error: Error) => handlers.onError?.(error));
    socket.on('close', (code: number, reason: Buffer) =>
      handlers.onClose?.({ code, reason: reason.toString() }),
    );

    return {
      subscribe,
      unsubscribe,
      subscribed: () => [...live],
      close: async () => {
        await unsubscribe([...live]);
        socket.close();
      },
    };
  }

  /**
   * A malformed frame must never take the socket down — one bad message would
   * otherwise cost every subsequent tick for every symbol.
   */
  private handleMessage(raw: Buffer, handlers: StreamHandlers): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString());
    } catch {
      this.logger.warn('Discarded non-JSON stream frame');
      return;
    }

    const message = finnhubStreamMessageSchema.safeParse(parsed);
    if (!message.success || message.data.type !== 'trade') return;

    for (const trade of message.data.data ?? []) {
      const tick = tickSchema.safeParse({
        symbol: trade.s,
        price: trade.p,
        volume: trade.v ?? 0,
        timestamp: trade.t,
        source: this.name,
      });

      if (tick.success) {
        handlers.onTick(tick.data);
      } else {
        this.logger.warn(`Discarded malformed trade for ${trade.s}`);
      }
    }
  }

  private async get(
    path: string,
    params: Record<string, string | number | undefined>,
  ): Promise<unknown> {
    if (!this.config.finnhubApiKey) {
      throw new Error('FinnhubAdapter used without FINNHUB_API_KEY');
    }

    await this.limiter.acquire();

    return fetchJson(
      buildUrl(REST_BASE_URL, path, {
        ...params,
        token: this.config.finnhubApiKey,
      }),
      {
        timeoutMs: this.config.httpTimeoutMs,
        maxRetries: this.config.httpMaxRetries,
      },
    );
  }

  /**
   * `fallbackSymbols` covers company news, where the endpoint is already scoped
   * to a ticker and `related` is often blank. General news keeps whatever
   * `related` holds; resolving the rest is the symbol extractor's job.
   */
  private toArticles(
    payload: unknown,
    fallbackSymbols: string[],
  ): NewsArticle[] {
    return finnhubArticleListSchema.parse(payload).flatMap((article) => {
      const related = (article.related ?? '')
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0 && part.length <= 10);

      const parsed = newsArticleSchema.safeParse({
        externalId: `${this.name}:${article.id}`,
        headline: article.headline,
        summary: article.summary ?? null,
        url: article.url ?? null,
        publisher: article.source ?? 'unknown',
        provider: this.name,
        publishedAt: article.datetime * 1_000,
        // Finnhub's free news endpoints ship no per-article sentiment; the
        // score stays null rather than being invented by an LLM.
        sentimentScore: null,
        symbols: related.length > 0 ? related : fallbackSymbols,
      });

      if (!parsed.success) {
        this.logger.warn(`Discarded malformed article ${article.id}`);
        return [];
      }
      return [parsed.data];
    });
  }
}

/** Finnhub's news endpoints want `YYYY-MM-DD`. */
function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}
