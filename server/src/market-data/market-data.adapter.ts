import type {
  Bar,
  BarInterval,
  CompanyProfile,
  MarketDataSource,
  NewsArticle,
  Quote,
  ScreenerCandidate,
  SectorPerformance,
  Tick,
} from '@artemis/shared';

/**
 * What a provider can actually do. Consumers ask the registry for adapters with
 * a capability rather than for a provider by name, so adding or dropping a
 * source never touches downstream code.
 */
export interface AdapterCapabilities {
  /** Live trade stream (WebSocket). */
  stream: boolean;
  quote: boolean;
  companyNews: boolean;
  generalNews: boolean;
  bars: boolean;
  /** Ranked lists of symbols: biggest movers, most active. */
  screener: boolean;
  /** Sector, industry and market cap for a symbol. */
  profile: boolean;
  /** Market-wide per-sector performance, for sector-relative comparison. */
  sectorPerformance: boolean;
  /**
   * Many symbols per request. This is what makes tracking a few hundred
   * symbols affordable on a free tier — one call instead of one per symbol.
   */
  bulkQuote: boolean;
  bulkBars: boolean;
}

export type CapabilityName = keyof AdapterCapabilities;

/**
 * Handle on an open stream.
 *
 * The subscription set is mutable because the universe is: symbols are
 * discovered and demoted continuously, and tearing the socket down to change
 * who is on it would drop ticks for every other symbol in the process.
 */
export interface StreamHandle {
  close(): Promise<void>;
  /** Idempotent — subscribing to an already-live symbol is a no-op. */
  subscribe(symbols: readonly string[]): Promise<void>;
  unsubscribe(symbols: readonly string[]): Promise<void>;
  /** What the socket is currently subscribed to. */
  subscribed(): readonly string[];
}

/**
 * Reconnection is the ingestion service's job, not the adapter's — it owns the
 * backoff policy and the staleness fallback to REST polling. The adapter just
 * reports what the socket did.
 */
export interface StreamHandlers {
  onTick: (tick: Tick) => void;
  onError?: (error: Error) => void;
  onClose?: (info: { code: number; reason: string }) => void;
}

export interface MarketDataAdapter {
  readonly name: MarketDataSource;
  readonly capabilities: AdapterCapabilities;

  /** False when the provider's API key is absent, so it is skipped entirely. */
  isEnabled(): boolean;

  getQuote(symbol: string): Promise<Quote>;

  /** News for one ticker over a date range (inclusive). */
  getCompanyNews(symbol: string, from: Date, to: Date): Promise<NewsArticle[]>;

  /** Broad-market news, not scoped to any ticker. */
  getGeneralNews(): Promise<NewsArticle[]>;

  /** Most recent `limit` bars, oldest first. Only when `capabilities.bars`. */
  getBars?(
    symbol: string,
    interval: BarInterval,
    limit: number,
  ): Promise<Bar[]>;

  /** Only when `capabilities.stream`. */
  connectStream?(
    symbols: string[],
    handlers: StreamHandlers,
  ): Promise<StreamHandle>;

  /**
   * Today's biggest gainers and losers. Only when `capabilities.screener`.
   */
  getMovers?(): Promise<ScreenerCandidate[]>;

  /** Today's highest-volume symbols. Only when `capabilities.screener`. */
  getMostActive?(): Promise<ScreenerCandidate[]>;

  /**
   * How each sector moved market-wide. Only when
   * `capabilities.sectorPerformance`.
   *
   * @param date `YYYY-MM-DD`; defaults to the most recent session.
   */
  getSectorPerformance?(date?: string): Promise<SectorPerformance[]>;

  /** Classification and size. Only when `capabilities.profile`. */
  getProfiles?(symbols: readonly string[]): Promise<CompanyProfile[]>;

  /**
   * Quotes for many symbols in one request. Symbols the provider has no data
   * for are omitted rather than returned empty, so the result may be shorter
   * than the input. Only when `capabilities.bulkQuote`.
   */
  getSnapshots?(symbols: readonly string[]): Promise<Quote[]>;

  /**
   * Bars for many symbols in one request, keyed by symbol, each oldest first.
   * Only when `capabilities.bulkBars`.
   */
  getBarsBulk?(
    symbols: readonly string[],
    interval: BarInterval,
    limit: number,
  ): Promise<Map<string, Bar[]>>;
}

/** Thrown when a capability is invoked on an adapter that does not have it. */
export class UnsupportedCapabilityError extends Error {
  constructor(provider: MarketDataSource, capability: CapabilityName) {
    super(`${provider} does not support "${capability}"`);
    this.name = 'UnsupportedCapabilityError';
  }
}
