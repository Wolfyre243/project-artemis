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

export const ticker = pgTable('ticker', {
  symbol: varchar('symbol', { length: 10 }).primaryKey(),
  name: varchar('name', { length: 255 }),
  exchange: varchar('exchange', { length: 50 }),
  isActive: boolean('is_active').notNull().default(true),
  origin: tickerOriginEnum('origin').notNull().default('watchlist'),
  /** 0-100 analytical score; null until the ticker has been evaluated once. */
  score: real('score'),
  buyRating: buyRatingEnum('buy_rating'),
  lastEvaluatedAt: timestamp('last_evaluated_at', { withTimezone: true }),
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
 * A buy candidate surfaced by broad-market news scanning — a symbol that is not
 * (yet) on the watchlist but cleared the mention-frequency, keyword and
 * optional price-surge thresholds.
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
    /** Mentions counted inside `windowMinutes` at the time of the trigger. */
    mentionCount: integer('mention_count').notNull(),
    windowMinutes: integer('window_minutes').notNull(),
    matchedKeywords: jsonb('matched_keywords').notNull().$type<string[]>(),
    /** Same-day percent change at trigger time; null when the check is off. */
    percentChange: doublePrecision('percent_change'),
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
