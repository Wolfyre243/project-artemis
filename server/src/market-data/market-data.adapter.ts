import type {
  Bar,
  BarInterval,
  MarketDataSource,
  NewsArticle,
  Quote,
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
}

export type CapabilityName = keyof AdapterCapabilities;

/** Handle on an open stream, so the ingestion service can tear it down. */
export interface StreamHandle {
  close(): Promise<void>;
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
}

/** Thrown when a capability is invoked on an adapter that does not have it. */
export class UnsupportedCapabilityError extends Error {
  constructor(provider: MarketDataSource, capability: CapabilityName) {
    super(`${provider} does not support "${capability}"`);
    this.name = 'UnsupportedCapabilityError';
  }
}
