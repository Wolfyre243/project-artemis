import {
  AnyPgColumn,
  bigint,
  doublePrecision,
  index,
  integer,
  primaryKey,
  real,
  text,
} from 'drizzle-orm/pg-core';
import { jsonb } from 'drizzle-orm/pg-core';
import {
  boolean,
  pgEnum,
  pgTable,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { timestamps } from './column.helpers';

/**
 * The kind of computation a rule performs. Each value maps to exactly one
 * evaluator function in the rule registry.
 */
export const ruleTypeEnum = pgEnum('rule_type', [
  'pct_move',
  'volume_ratio',
  'relative_volume',
  'rsi',
  'sma_cross',
  'headline_spike',
  'news_sentiment',
  'mention_spike',
]);

/**
 * Which notification path a triggered rule takes. `template` renders a
 * deterministic message; `ai` is reserved for the Phase 2 RAG digest worker and
 * falls back to `template` until that worker exists.
 */
export const ruleTierEnum = pgEnum('rule_tier', ['template', 'ai']);

/** Which ingestion door produced a signal. */
export const signalSourcePathEnum = pgEnum('signal_source_path', [
  'price',
  'news',
]);

/** Directional reading of a triggered rule. */
export const signalDirectionEnum = pgEnum('signal_direction', [
  'bullish',
  'bearish',
  'neutral',
]);

/** Bar intervals Artemis persists. */
export const barIntervalEnum = pgEnum('bar_interval', ['1m', '5m', '1d']);

/** How a ticker entered the watchlist. */
export const tickerOriginEnum = pgEnum('ticker_origin', [
  'watchlist',
  'discovered',
]);

/**
 * How a ticker is currently ingested. Deliberately separate from
 * `ticker_origin`: origin records how a symbol arrived and never changes,
 * while the tier is reassigned every allocation pass as symbols compete for
 * the limited number of WebSocket slots.
 *
 * - `stream` — subscribed on the live socket.
 * - `poll` — covered by the bulk REST snapshot poller instead.
 * - `dormant` — kept for history but no longer ingested.
 */
export const tickerIngestTierEnum = pgEnum('ticker_ingest_tier', [
  'stream',
  'poll',
  'dormant',
]);

/**
 * Which scanner surfaced a ticker. Mirrors the shared `MarketDataSource`
 * values plus `news`, because the broad-market news scan is a discovery door
 * in its own right rather than a provider.
 */
export const discoverySourceEnum = pgEnum('discovery_source', [
  'finnhub',
  'twelvedata',
  'fmp',
  'alpaca',
  'news',
]);

/** Coarse rating derived from `ticker.score`. */
export const buyRatingEnum = pgEnum('buy_rating', [
  'strong_sell',
  'sell',
  'hold',
  'buy',
  'strong_buy',
]);

/** Lifecycle of a broad-market buy recommendation. */
export const recommendationStatusEnum = pgEnum('recommendation_status', [
  'pending',
  'promoted',
  'rejected',
]);

/** Which scan admitted a candidate, and therefore which metrics justify it. */
export const recommendationKindEnum = pgEnum('recommendation_kind', [
  'news_mention',
  'mover',
  'most_active',
  'sector_screen',
]);

/**
 * The industry buckets candidates are allocated across, so a single hot sector
 * cannot consume the whole candidate pool. `slug` is the natural key the seed
 * upserts on, in the same style as `ticker.symbol` and `rule.name`.
 */
export const sector = pgTable('sector', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: varchar('slug', { length: 64 }).notNull().unique(),
  name: varchar('name', { length: 100 }).notNull(),
  /** Ceiling on how many discovered candidates this sector may hold at once. */
  candidateQuota: integer('candidate_quota').notNull().default(12),
  isActive: boolean('is_active').notNull().default(true),
});

/**
 * A sector's aggregate behaviour at one point in time, captured on every
 * discovery scan. Sector-relative scoring reads the most recent row: a 4% move
 * means something very different in utilities than in biotech, and this is what
 * lets the filter and the scorer tell those apart.
 */
export const sectorSnapshot = pgTable(
  'sector_snapshot',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sectorId: uuid('sector_id')
      .notNull()
      .references(() => sector.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    capturedAt: timestamp('captured_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * Median |percent change| across the scanned sample — a *dispersion*
     * measure: how far a typical member of this sector moved, in either
     * direction. This is the denominator the discovery filter divides by.
     */
    medianAbsPercentChange: doublePrecision('median_abs_percent_change'),
    /**
     * Signed market-wide average change — a *drift* measure: how much of a
     * member's move is simply the sector moving. Deliberately a separate
     * column from the median above, because averaging cancels opposing moves
     * out and the two numbers answer different questions.
     */
    averagePercentChange: doublePrecision('average_percent_change'),
    medianRelativeVolume: doublePrecision('median_relative_volume'),
    /** How many symbols the medians were computed from. */
    sampleSize: integer('sample_size').notNull(),
    ...timestamps,
  },
  (table) => [
    index('sector_snapshot_sector_captured_at_idx').on(
      table.sectorId,
      table.capturedAt.desc(),
    ),
  ],
);

export const ticker = pgTable('ticker', {
  symbol: varchar('symbol', { length: 10 }).primaryKey(),
  name: varchar('name', { length: 255 }),
  exchange: varchar('exchange', { length: 50 }),
  isActive: boolean('is_active').notNull().default(true),
  origin: tickerOriginEnum('origin').notNull().default('watchlist'),
  ingestTier: tickerIngestTierEnum('ingest_tier').notNull().default('poll'),
  sectorId: uuid('sector_id').references((): AnyPgColumn => sector.id, {
    // A sector is a classification, not an owner — losing it must not delete
    // the ticker or its price history.
    onDelete: 'set null',
    onUpdate: 'cascade',
  }),
  /** Finer than the sector, e.g. "Semiconductors". From the provider profile. */
  industry: varchar('industry', { length: 255 }),
  /** 0-100 analytical score; null until the ticker has been evaluated once. */
  score: real('score'),
  /** `score` renormalised against the ticker's own sector; null when unknown. */
  sectorRelativeScore: real('sector_relative_score'),
  buyRating: buyRatingEnum('buy_rating'),
  lastEvaluatedAt: timestamp('last_evaluated_at', { withTimezone: true }),
  /** Which scanner surfaced this ticker; null for the seeded watchlist. */
  discoverySource: discoverySourceEnum('discovery_source'),
  discoveredAt: timestamp('discovered_at', { withTimezone: true }),
  /** Last tick or quote actually ingested — drives demotion of dead symbols. */
  lastPriceAt: timestamp('last_price_at', { withTimezone: true }),
  marketCap: bigint('market_cap', { mode: 'number' }),
  /** Average daily volume, for the liquidity floor. */
  avgVolume: bigint('avg_volume', { mode: 'number' }),
  addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
});

export const rule = pgTable('rule', {
  id: uuid('id').defaultRandom().primaryKey(),
  // Natural key: the seed upserts on this, so reruns update rather than duplicate.
  name: varchar('name', { length: 255 }).notNull().unique(),
  type: ruleTypeEnum('type').notNull(),
  params: jsonb('params').notNull().$type<Record<string, unknown>>(),
  tier: ruleTierEnum('tier').notNull().default('template'),
  cooldownSeconds: integer('cooldown_seconds').notNull().default(300),
  isActive: boolean('is_active').notNull().default(true),
});

export const news = pgTable('news', {
  id: uuid('id').defaultRandom().primaryKey(),
  /**
   * Provider-namespaced identifier (e.g. `finnhub:7391882`). Unique, so
   * re-polling an article the poller has already seen is a no-op at the
   * database level as well as in the Redis dedup cache.
   */
  externalId: varchar('external_id', { length: 255 }).notNull().unique(),
  headline: text('headline').notNull(),
  summary: text('summary'),
  url: text('url'),
  sourceId: uuid('source_id').references((): AnyPgColumn => source.id, {
    onDelete: 'cascade',
    onUpdate: 'cascade',
  }),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
  sentimentScore: real('sentiment_score'),
  ...timestamps,
});

export const source = pgTable('source', {
  id: uuid('id').defaultRandom().primaryKey(),
  /** Stable lookup key, e.g. `reuters`. */
  slug: varchar('slug', { length: 100 }).notNull().unique(),
  name: varchar('name', { length: 100 }).notNull(),
  ...timestamps,
});

// Conjunction table for ticker to news
export const tickerNews = pgTable(
  'ticker_news',
  {
    symbol: varchar('symbol', { length: 10 })
      .notNull()
      .references(() => ticker.symbol, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    newsId: uuid('news_id')
      .notNull()
      .references(() => news.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    ...timestamps,
  },
  (table) => [
    primaryKey({
      columns: [table.symbol, table.newsId],
    }),
  ],
);

/**
 * Every rule trigger that survived the cooldown gate, regardless of whether it
 * arrived via the WebSocket price path or the news poll. Single source of truth
 * for the decision engine and for backtesting.
 */
export const signal = pgTable(
  'signal',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    symbol: varchar('symbol', { length: 10 })
      .notNull()
      .references(() => ticker.symbol, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => rule.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    triggeredAt: timestamp('triggered_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    direction: signalDirectionEnum('direction').notNull(),
    sourcePath: signalSourcePathEnum('source_path').notNull(),
    /** The computed values that tripped the rule, for rendering and audit. */
    metrics: jsonb('metrics')
      .notNull()
      .$type<Record<string, number | string | boolean | null>>(),
    /** What the cooldown gate keyed on: `{symbol}:{ruleId}:{bucket}`. */
    dedupKey: text('dedup_key').notNull(),
    ...timestamps,
  },
  (table) => [
    index('signal_symbol_triggered_at_idx').on(
      table.symbol,
      table.triggeredAt.desc(),
    ),
    index('signal_rule_triggered_at_idx').on(
      table.ruleId,
      table.triggeredAt.desc(),
    ),
  ],
);

/**
 * Historical OHLCV. The 1m rows are closed off the Redis trade window once a
 * minute; longer intervals are backfilled from adapters when an indicator needs
 * more history than the live window holds.
 */
export const bar = pgTable(
  'bar',
  {
    symbol: varchar('symbol', { length: 10 })
      .notNull()
      .references(() => ticker.symbol, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    interval: barIntervalEnum('interval').notNull(),
    openTime: timestamp('open_time', { withTimezone: true }).notNull(),
    open: doublePrecision('open').notNull(),
    high: doublePrecision('high').notNull(),
    low: doublePrecision('low').notNull(),
    close: doublePrecision('close').notNull(),
    volume: bigint('volume', { mode: 'number' }).notNull(),
    ...timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.symbol, table.interval, table.openTime] }),
  ],
);

/**
 * A buy candidate surfaced by one of the discovery scans — a symbol that is not
 * (yet) on the watchlist but cleared that scan's thresholds. `kind` says which
 * door it came through, which in turn says which of the nullable metric columns
 * carry the justification: mention counts for `news_mention`, relative volume
 * and percent change for the screener kinds.
 */
export const recommendation = pgTable(
  'recommendation',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    symbol: varchar('symbol', { length: 10 })
      .notNull()
      .references(() => ticker.symbol, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    kind: recommendationKindEnum('kind').notNull().default('news_mention'),
    /**
     * Mentions counted inside `windowMinutes` at the time of the trigger.
     * Null for screener-sourced candidates, which have no mention history.
     */
    mentionCount: integer('mention_count'),
    windowMinutes: integer('window_minutes'),
    matchedKeywords: jsonb('matched_keywords').notNull().$type<string[]>(),
    /** Same-day percent change at trigger time; null when the check is off. */
    percentChange: doublePrecision('percent_change'),
    /** Volume against the symbol's own average — the screener's core metric. */
    relativeVolume: doublePrecision('relative_volume'),
    /** How far the move stood out against its sector's median at admission. */
    sectorRelativeScore: real('sector_relative_score'),
    avgVolume: bigint('avg_volume', { mode: 'number' }),
    status: recommendationStatusEnum('status').notNull().default('pending'),
    ...timestamps,
  },
  (table) => [
    index('recommendation_symbol_created_at_idx').on(
      table.symbol,
      table.createdAt.desc(),
    ),
  ],
);
