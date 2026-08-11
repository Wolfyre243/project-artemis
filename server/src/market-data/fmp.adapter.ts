import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  barSchema,
  companyProfileSchema,
  quoteSchema,
  screenerCandidateSchema,
  sectorPerformanceSchema,
  type Bar,
  type BarInterval,
  type CompanyProfile,
  type MarketDataSource,
  type NewsArticle,
  type Quote,
  type ScreenerCandidate,
  type SectorPerformance,
} from '@artemis/shared';
import { MarketDataConfigProvider } from '@/config/market-data.config';
import { REDIS_CLIENT_TOKEN, type RedisClient } from '@/redis/redis.module';
import { buildUrl, fetchJson } from './http.util';
import {
  AdapterCapabilities,
  MarketDataAdapter,
  UnsupportedCapabilityError,
} from './market-data.adapter';
import { TokenBucket } from './rate-limiter';

const REST_BASE_URL = 'https://financialmodelingprep.com/stable';

/**
 * Profiles per request.
 *
 * One, and not by choice: `profile?symbol=A,B,C` returns an empty array with
 * HTTP 200 rather than an error, so a comma list fails silently. Discovery
 * rations these calls and caches every answer for a month — see
 * `ProfileService`.
 */
const PROFILE_CHUNK_SIZE = 1;

/** Our interval enum in FMP's vocabulary. */
const INTERVAL_PARAM: Record<BarInterval, string> = {
  '1m': '1min',
  '5m': '5min',
  '1d': '1day',
};

/** `biggest-gainers`, `biggest-losers` and `most-actives` share this shape. */
const moverRowSchema = z.object({
  symbol: z.string(),
  name: z.string().nullable().optional(),
  price: z.number().nullable().optional(),
  change: z.number().nullable().optional(),
  changesPercentage: z.number().nullable().optional(),
  exchange: z.string().nullable().optional(),
});

const moverResponseSchema = z.array(moverRowSchema);

/** One row per sector per exchange. */
const sectorPerformanceRowSchema = z.object({
  date: z.string(),
  sector: z.string(),
  exchange: z.string().nullable().optional(),
  averageChange: z.number(),
});

const sectorPerformanceResponseSchema = z.array(sectorPerformanceRowSchema);

const profileRowSchema = z.object({
  symbol: z.string(),
  companyName: z.string().nullable().optional(),
  sector: z.string().nullable().optional(),
  industry: z.string().nullable().optional(),
  exchange: z.string().nullable().optional(),
  exchangeShortName: z.string().nullable().optional(),
  marketCap: z.number().nullable().optional(),
  averageVolume: z.number().nullable().optional(),
  price: z.number().nullable().optional(),
});

const profileResponseSchema = z.array(profileRowSchema);

const quoteRowSchema = z.object({
  symbol: z.string(),
  price: z.number(),
  open: z.number().nullable().optional(),
  dayHigh: z.number().nullable().optional(),
  dayLow: z.number().nullable().optional(),
  previousClose: z.number().nullable().optional(),
  changePercentage: z.number().nullable().optional(),
  volume: z.number().nullable().optional(),
  timestamp: z.number().nullable().optional(),
});

const quoteResponseSchema = z.array(quoteRowSchema);

const historicalRowSchema = z.object({
  date: z.string(),
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number().nullable().optional(),
});

const historicalResponseSchema = z.array(historicalRowSchema);

/**
 * Financial Modeling Prep. Two things only it provides:
 *
 * 1. **Sector classification** (`profile`), which is what the per-sector
 *    candidate quota is enforced on.
 * 2. **Market-wide sector performance**, the authoritative version of the
 *    baseline the discovery filter compares candidates against. Deriving that
 *    from the scan's own results instead would be badly biased — a movers list
 *    over-represents symbols that are already moving, by construction.
 *
 * `company-screener` and `stock-list` are **not** available on the free tier
 * (HTTP 402), so this adapter deliberately does not implement a fundamental
 * screen. Its movers lists are used instead, as a second source alongside
 * Alpaca's with different exchange coverage.
 *
 * The free tier is a *daily* quota rather than a rate, so the per-minute token
 * bucket every other adapter relies on cannot protect it — a slow trickle of
 * calls exhausts the day just as surely as a burst. Hence the Redis-backed day
 * counter below: it survives restarts, which an in-process counter would not,
 * and a restart loop is exactly when a budget is most easily burned.
 */
@Injectable()
export class FmpAdapter implements MarketDataAdapter {
  readonly name: MarketDataSource = 'fmp';

  readonly capabilities: AdapterCapabilities = {
    stream: false,
    quote: true,
    companyNews: false,
    generalNews: false,
    bars: true,
    screener: true,
    profile: true,
    sectorPerformance: true,
    bulkQuote: false,
    bulkBars: false,
  };

  private readonly logger = new Logger(FmpAdapter.name);
  private readonly limiter: TokenBucket;

  constructor(
    private readonly config: MarketDataConfigProvider,
    @Inject(REDIS_CLIENT_TOKEN) private readonly redis: RedisClient,
  ) {
    this.limiter = new TokenBucket(config.fmpRateLimitPerMinute, 60_000);
  }

  isEnabled(): boolean {
    return Boolean(this.config.fmpApiKey);
  }

  /** Requests spent today, for diagnostics and the discovery scan's logging. */
  async budgetUsed(): Promise<number> {
    const raw = await this.redis.get(budgetKey());
    return raw ? Number(raw) : 0;
  }

  async getQuote(symbol: string): Promise<Quote> {
    const payload = await this.get('quote', { symbol });
    const [raw] = quoteResponseSchema.parse(payload);
    if (!raw) throw new Error(`FMP returned no quote for ${symbol}`);

    return quoteSchema.parse({
      symbol: raw.symbol,
      price: raw.price,
      open: raw.open ?? null,
      high: raw.dayHigh ?? null,
      low: raw.dayLow ?? null,
      previousClose: raw.previousClose ?? null,
      percentChange: raw.changePercentage ?? null,
      volume: raw.volume ?? null,
      timestamp: raw.timestamp ? raw.timestamp * 1_000 : Date.now(),
      source: this.name,
    });
  }

  /**
   * Biggest gainers and losers, merged. Direction is not dropped — it survives
   * in `percentChange`'s sign, and a large fall is as much a discovery signal
   * as a large rise.
   *
   * Two requests, so this belongs to the daily pass rather than the intraday
   * one.
   */
  async getMovers(): Promise<ScreenerCandidate[]> {
    const [gainers, losers] = await Promise.all([
      this.get('biggest-gainers', {}),
      this.get('biggest-losers', {}),
    ]);

    return [...this.toCandidates(gainers), ...this.toCandidates(losers)];
  }

  async getMostActive(): Promise<ScreenerCandidate[]> {
    return this.toCandidates(await this.get('most-actives', {}));
  }

  /**
   * How each sector moved market-wide.
   *
   * FMP returns one row per sector *per exchange*; they are averaged into a
   * single figure per sector here, because a symbol's sector is what the quota
   * and the filter key on, not the venue it happens to list on.
   */
  async getSectorPerformance(date?: string): Promise<SectorPerformance[]> {
    const payload = await this.get('sector-performance-snapshot', {
      date: date ?? toIsoDate(new Date()),
    });

    const rows = sectorPerformanceResponseSchema.parse(payload);
    const bySector = new Map<
      string,
      { total: number; count: number; date: string }
    >();

    for (const row of rows) {
      const entry = bySector.get(row.sector) ?? {
        total: 0,
        count: 0,
        date: row.date,
      };
      entry.total += row.averageChange;
      entry.count += 1;
      bySector.set(row.sector, entry);
    }

    return [...bySector].flatMap(([sector, entry]) => {
      const parsed = sectorPerformanceSchema.safeParse({
        sector,
        averagePercentChange: entry.total / entry.count,
        date: entry.date,
        source: this.name,
      });

      if (!parsed.success) {
        this.logger.warn(`Discarded malformed sector row ${sector}`);
        return [];
      }
      return [parsed.data];
    });
  }

  private toCandidates(payload: unknown): ScreenerCandidate[] {
    return moverResponseSchema.parse(payload).flatMap((row) => {
      const parsed = screenerCandidateSchema.safeParse({
        symbol: row.symbol,
        name: row.name ?? null,
        price: row.price ?? null,
        percentChange: row.changesPercentage ?? null,
        exchange: row.exchange ?? null,
        source: this.name,
      });

      if (!parsed.success) {
        this.logger.warn(`Discarded malformed mover row ${row.symbol}`);
        return [];
      }
      return [parsed.data];
    });
  }

  /** Sector, industry and size — the classification the quota depends on. */
  async getProfiles(symbols: readonly string[]): Promise<CompanyProfile[]> {
    if (symbols.length === 0) return [];

    const profiles: CompanyProfile[] = [];

    for (let i = 0; i < symbols.length; i += PROFILE_CHUNK_SIZE) {
      const chunk = symbols.slice(i, i + PROFILE_CHUNK_SIZE);
      const payload = await this.get('profile', { symbol: chunk.join(',') });

      for (const row of profileResponseSchema.parse(payload)) {
        const parsed = companyProfileSchema.safeParse({
          symbol: row.symbol,
          name: row.companyName ?? null,
          sector: row.sector ?? null,
          industry: row.industry ?? null,
          exchange: row.exchangeShortName ?? row.exchange ?? null,
          marketCap: row.marketCap ?? null,
          avgVolume: row.averageVolume ?? null,
          source: this.name,
        });

        if (!parsed.success) {
          this.logger.warn(`Discarded malformed profile ${row.symbol}`);
          continue;
        }
        profiles.push(parsed.data);
      }
    }

    return profiles;
  }

  async getBars(
    symbol: string,
    interval: BarInterval,
    limit: number,
  ): Promise<Bar[]> {
    const path =
      interval === '1d'
        ? 'historical-price-eod/full'
        : `historical-chart/${INTERVAL_PARAM[interval]}`;

    const payload = await this.get(path, { symbol });

    // FMP returns newest first; downstream indicators expect oldest first.
    return historicalResponseSchema
      .parse(payload)
      .slice(0, limit)
      .flatMap((row) => {
        const parsed = barSchema.safeParse({
          symbol,
          interval,
          openTime: parseFmpDate(row.date),
          open: row.open,
          high: row.high,
          low: row.low,
          close: row.close,
          volume: row.volume ?? 0,
          source: this.name,
        });

        if (!parsed.success) {
          this.logger.warn(`Discarded malformed bar for ${symbol}`);
          return [];
        }
        return [parsed.data];
      })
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
    if (!this.config.fmpApiKey) {
      throw new Error('FmpAdapter used without FMP_API_KEY');
    }

    await this.claimDailyBudget();
    await this.limiter.acquire();

    return fetchJson(
      buildUrl(REST_BASE_URL, path, {
        ...params,
        apikey: this.config.fmpApiKey,
      }),
      {
        timeoutMs: this.config.httpTimeoutMs,
        maxRetries: this.config.httpMaxRetries,
      },
    );
  }

  /**
   * Increments the day's counter and throws once the budget is spent.
   *
   * `INCR` is atomic, so concurrent callers cannot both slip past the last
   * unit. The key expires after two days rather than at midnight: an exact
   * rollover would need a timezone decision this adapter has no business
   * making, and the counter is re-created on the first call of a new day
   * regardless.
   */
  private async claimDailyBudget(): Promise<void> {
    const key = budgetKey();
    const used = await this.redis.incr(key);
    if (used === 1) await this.redis.expire(key, 2 * 24 * 60 * 60);

    if (used > this.config.fmpDailyRequestBudget) {
      throw new Error(
        `FMP daily request budget exhausted (${this.config.fmpDailyRequestBudget})`,
      );
    }
  }
}

/** `budget:fmp:YYYY-MM-DD` in UTC. */
function budgetKey(): string {
  return `budget:fmp:${new Date().toISOString().slice(0, 10)}`;
}

/** FMP's date parameters want `YYYY-MM-DD`. */
function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** FMP dates are `YYYY-MM-DD` or `YYYY-MM-DD HH:mm:ss`, always US/Eastern. */
function parseFmpDate(date: string): number {
  const normalized = date.includes(' ')
    ? `${date.replace(' ', 'T')}Z`
    : `${date}T00:00:00Z`;
  return Date.parse(normalized);
}
