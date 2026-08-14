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
  vector,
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
  'ai_conviction',
]);

/**
 * Which notification path a triggered rule takes. `template` renders a
 * deterministic message; `ai` routes to the RAG digest worker, which falls back
 * to `template` whenever the AI layer is disabled or its call fails — so an `ai`
 * rule always produces an alert, just a plainer one.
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
 * values plus `news` and `ai`, because the broad-market news scan and the
 * Phase 2 article-intelligence pass are each a discovery door in their own
 * right rather than a provider. Deliberately wider than `MarketDataSource`,
 * so do not assume the two enums can be cast to one another.
 */
export const discoverySourceEnum = pgEnum('discovery_source', [
  'finnhub',
  'twelvedata',
  'fmp',
  'alpaca',
  'news',
  'ai',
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
  'ai_news',
]);

/**
 * What produced an `event` row. Every value is AI output, which is why the
 * decision engine never reads that table (`docs/PLAN.md` §4.5).
 *
 * - `signal_digest` — the RAG digest written for one triggered signal.
 * - `article_intel` — the reasoning behind an AI-admitted ticker.
 * - `theme_scan` — the description of a theme whose momentum was detected.
 * - `rerate` — the thesis behind a revised `ticker.ai_score`.
 * - `window_digest` — an AI-written periodic digest of one time window.
 */
export const aiEventKindEnum = pgEnum('ai_event_kind', [
  'signal_digest',
  'article_intel',
  'theme_scan',
  'rerate',
  'window_digest',
]);

/**
 * Which judgment produced a forecast. All three go through the same
 * corroboration and conviction gate, and all three are graded identically —
 * the value exists so hit rates can be compared per door.
 */
export const forecastSourceEnum = pgEnum('forecast_source', [
  'admission',
  'rerate',
  'digest',
]);

/**
 * The kind of catalyst an article describes. A closed taxonomy rather than a
 * free-text label on purpose: the re-rating trigger keys off specific values,
 * and a model inventing a new catalyst name every week would silently stop
 * matching.
 */
export const catalystKindEnum = pgEnum('catalyst_kind', [
  'earnings',
  'guidance',
  'mna',
  'regulatory',
  'product',
  'contract',
  'analyst',
  'macro',
  'legal',
  'other',
]);

/**
 * How directly an article concerns a symbol. `primary` symbols are the ones
 * the article is *about* and the only ones eligible for admission; `peer`
 * symbols are read-through mentions (a supplier, a competitor) that inform
 * theme aggregation but never admit anything on their own.
 */
export const intelSymbolRoleEnum = pgEnum('intel_symbol_role', [
  'primary',
  'peer',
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
  /**
   * The AI layer's own 0-100 read, kept strictly separate from `score` above.
   *
   * `SignalService.rescore` rewrites `score` on every signal from structured
   * `signal` rows alone, so an AI write to that column would be clobbered
   * within minutes *and* would feed model output back into the deterministic
   * scorer's input. Two columns means the deterministic number stays
   * deterministic and the two readings can be compared — which is exactly what
   * triggers a re-rate when they diverge.
   */
  aiScore: real('ai_score'),
  aiRating: buyRatingEnum('ai_rating'),
  /** The model's own confidence in `ai_score`, 0-1. */
  aiConfidence: real('ai_confidence'),
  aiRatedAt: timestamp('ai_rated_at', { withTimezone: true }),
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

export const news = pgTable(
  'news',
  {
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
    /**
     * SHA-1 of the normalised headline. Deliberately not unique: syndicated
     * copies are all legitimately separate articles, and the point of the
     * column is to be able to *group* them later. Corroboration counts
     * distinct fingerprints, so four wires carrying one press release count
     * as one source rather than four. Null on rows written before the column
     * existed; those fall back to being their own singleton cluster.
     */
    headlineFingerprint: varchar('headline_fingerprint', { length: 40 }),
    ...timestamps,
  },
  (table) => [
    index('news_published_at_idx').on(table.publishedAt.desc()),
    index('news_headline_fingerprint_idx').on(table.headlineFingerprint),
  ],
);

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

/**
 * Everything the AI layer has ever written, with the embedding that makes it
 * retrievable (`docs/PLAN.md` §4.6).
 *
 * This is the long-term memory half of the RAG loop: a digest written today is
 * retrieved as context for a similar event next month, which is what "the
 * system gets smarter over time" means concretely.
 *
 * **The decision engine must never read this table.** It is the code-level
 * boundary for "AI explains, deterministic rules decide" — every row here is
 * model-generated prose, and the only durable input a decision is allowed to
 * take is a structured `signal` row.
 */
export const event = pgTable(
  'event',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    /** Null for market-wide events, e.g. a theme scan spanning many symbols. */
    symbol: varchar('symbol', { length: 10 }).references(
      (): AnyPgColumn => ticker.symbol,
      { onDelete: 'cascade', onUpdate: 'cascade' },
    ),
    kind: aiEventKindEnum('kind').notNull(),
    /** The generated text, exactly as it was sent. */
    summary: text('summary').notNull(),
    /**
     * 1536 dimensions is `text-embedding-3-small`. Hardcoded rather than
     * configurable: the column type cannot change without a migration, so an
     * env var promising otherwise would be a lie.
     */
    embedding: vector('embedding', { dimensions: 1536 }),
    model: varchar('model', { length: 64 }).notNull(),
    promptTokens: integer('prompt_tokens'),
    completionTokens: integer('completion_tokens'),
    /** The signal this digest explains; null for the non-signal event kinds. */
    signalId: uuid('signal_id').references((): AnyPgColumn => signal.id, {
      onDelete: 'set null',
      onUpdate: 'cascade',
    }),
    /** When the described event happened, not when the row was written. */
    occurredAt: timestamp('occurred_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    ...timestamps,
  },
  (table) => [
    index('event_symbol_occurred_at_idx').on(
      table.symbol,
      table.occurredAt.desc(),
    ),
    // HNSW over cosine distance: retrieval is always "most similar past event",
    // never an exact match, and the corpus grows without bound.
    index('event_embedding_idx').using(
      'hnsw',
      table.embedding.op('vector_cosine_ops'),
    ),
  ],
);

/**
 * One model reading of one article: what happened, to whom, and whether it
 * points forward.
 *
 * `news.sentiment_score` (the provider's) is deliberately untouched and remains
 * the only input to the `news_sentiment` rule, per `docs/PLAN.md` §5. The
 * `sentiment` column here is the model's own and feeds theme aggregation and
 * admission only — never a rule.
 */
export const articleIntel = pgTable(
  'article_intel',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    /**
     * Unique: one reading per article, ever. Re-polling an article that has
     * already been read must not spend a second call on it.
     */
    newsId: uuid('news_id')
      .notNull()
      .unique()
      .references((): AnyPgColumn => news.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    catalyst: catalystKindEnum('catalyst').notNull(),
    /** The model's own reading, -1 to 1. Not the provider's score. */
    sentiment: real('sentiment').notNull(),
    /** Whether the article implies something about the future, not just the past. */
    forwardLooking: boolean('forward_looking').notNull(),
    /** How far out the implication runs; null when the model would be guessing. */
    horizonDays: integer('horizon_days'),
    /** 0-1: how much this adds over what the feed already said. */
    novelty: real('novelty').notNull(),
    confidence: real('confidence').notNull(),
    /** Short justification, for audit and for the admission message. */
    rationale: text('rationale').notNull(),
    model: varchar('model', { length: 64 }).notNull(),
    ...timestamps,
  },
  (table) => [index('article_intel_created_at_idx').on(table.createdAt.desc())],
);

/**
 * Which symbols an article concerns. A junction rather than an array column,
 * per the normalisation rule, and deliberately **without** a foreign key to
 * `ticker`: the entire point of this table is symbols that are not tracked yet,
 * and a constraint would reject exactly the rows worth keeping.
 */
export const articleIntelSymbol = pgTable(
  'article_intel_symbol',
  {
    intelId: uuid('intel_id')
      .notNull()
      .references((): AnyPgColumn => articleIntel.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    symbol: varchar('symbol', { length: 10 }).notNull(),
    role: intelSymbolRoleEnum('role').notNull(),
    direction: signalDirectionEnum('direction').notNull(),
    confidence: real('confidence').notNull(),
    ...timestamps,
  },
  (table) => [
    primaryKey({ columns: [table.intelId, table.symbol] }),
    index('article_intel_symbol_symbol_idx').on(table.symbol),
  ],
);

/**
 * A narrative running through the feed — "data-centre buildout", "GLP-1
 * supply" — finer than a sector and not fixed in advance.
 *
 * The model proposes the label; the slug is derived deterministically from it
 * so two different phrasings of the same idea collapse to one row. `slug` is
 * the natural key upserts key on, in the same style as `ticker.symbol` and
 * `sector.slug`.
 */
export const theme = pgTable('theme', {
  id: uuid('id').defaultRandom().primaryKey(),
  slug: varchar('slug', { length: 64 }).notNull().unique(),
  label: varchar('label', { length: 120 }).notNull(),
  /** The sector this theme mostly sits in; null when it spans several. */
  sectorId: uuid('sector_id').references((): AnyPgColumn => sector.id, {
    onDelete: 'set null',
    onUpdate: 'cascade',
  }),
  ...timestamps,
});

export const articleIntelTheme = pgTable(
  'article_intel_theme',
  {
    intelId: uuid('intel_id')
      .notNull()
      .references((): AnyPgColumn => articleIntel.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    themeId: uuid('theme_id')
      .notNull()
      .references((): AnyPgColumn => theme.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    /** How central the theme is to this article, 0-1. */
    strength: real('strength').notNull(),
    ...timestamps,
  },
  (table) => [primaryKey({ columns: [table.intelId, table.themeId] })],
);

/**
 * A theme's coverage at one point in time — the `sector_snapshot` pattern
 * applied to narratives instead of industries.
 *
 * Momentum is what matters here, not level: three articles an hour about data
 * centres is unremarkable if that is the usual rate and notable if the usual
 * rate is zero. The z-score column is that comparison, and it is null whenever
 * the baseline is too thin to support one.
 */
export const themeSnapshot = pgTable(
  'theme_snapshot',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    themeId: uuid('theme_id')
      .notNull()
      .references((): AnyPgColumn => theme.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    capturedAt: timestamp('captured_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    /** Articles carrying this theme inside the aggregation window. */
    articleCount: integer('article_count').notNull(),
    /** How many distinct symbols those articles named. */
    distinctSymbols: integer('distinct_symbols').notNull(),
    meanSentiment: doublePrecision('mean_sentiment'),
    /** Current article rate against the trailing hourly baseline. */
    momentumZScore: doublePrecision('momentum_z_score'),
    /** Baseline mentions the z-score rests on; 0 means it has no history. */
    sampleSize: integer('sample_size').notNull(),
    ...timestamps,
  },
  (table) => [
    index('theme_snapshot_theme_captured_at_idx').on(
      table.themeId,
      table.capturedAt.desc(),
    ),
  ],
);

/**
 * A dated, falsifiable claim about where a symbol is headed.
 *
 * This table exists so "confidence" can eventually mean something measured. A
 * row is written whenever the AI states a direction, and a deterministic cron
 * fills `resolved_at`, `realized_percent` and `directional_hit` once the
 * horizon has elapsed. The resulting hit rate feeds back into the conviction
 * arithmetic as a calibration factor, which is the only honest way to earn the
 * word "accuracy".
 *
 * Like `event`, this is AI output: **the decision engine must never read this
 * table** (`docs/PLAN.md` §4.5).
 */
export const forecast = pgTable(
  'forecast',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    symbol: varchar('symbol', { length: 10 })
      .notNull()
      .references((): AnyPgColumn => ticker.symbol, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    source: forecastSourceEnum('source').notNull(),
    /** The generated text this forecast accompanied; null if none was stored. */
    eventId: uuid('event_id').references((): AnyPgColumn => event.id, {
      onDelete: 'set null',
      onUpdate: 'cascade',
    }),
    stance: signalDirectionEnum('stance').notNull(),
    aiScore: real('ai_score').notNull(),
    /** The composite gate value, not the model's own confidence. */
    conviction: real('conviction').notNull(),
    /**
     * The conviction breakdown exactly as it was computed. Stored rather than
     * recomputed because the thresholds it was measured against are tunable,
     * and a later tuning must not silently rewrite history.
     */
    factors: jsonb('factors').notNull().$type<Record<string, number>>(),
    /** Null when the model declined to put a number on the size of the move. */
    expectedMovePercent: real('expected_move_percent'),
    horizonDays: integer('horizon_days').notNull(),
    /** The price the claim was made against; the denominator when grading. */
    basePrice: real('base_price').notNull(),
    madeAt: timestamp('made_at', { withTimezone: true }).notNull().defaultNow(),
    /** Null until the horizon has elapsed and the grader has run. */
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    realizedPercent: real('realized_percent'),
    /** Whether the direction was right, regardless of the magnitude. */
    directionalHit: boolean('directional_hit'),
    ...timestamps,
  },
  (table) => [
    index('forecast_symbol_made_at_idx').on(table.symbol, table.madeAt.desc()),
    index('forecast_resolved_at_idx').on(table.resolvedAt, table.madeAt),
  ],
);

/**
 * Which articles a forecast actually leaned on.
 *
 * Written from the citations that survived validation — a citation naming an
 * article outside the evidence block never reaches this table. That is the
 * provenance record: after the fact, every claim can be traced to the specific
 * rows the model was shown and chose to cite.
 */
export const forecastCitation = pgTable(
  'forecast_citation',
  {
    forecastId: uuid('forecast_id')
      .notNull()
      .references((): AnyPgColumn => forecast.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    newsId: uuid('news_id')
      .notNull()
      .references((): AnyPgColumn => news.id, {
        onDelete: 'cascade',
        onUpdate: 'cascade',
      }),
    /** Whether this article was cited for or against the forecast's stance. */
    stance: signalDirectionEnum('stance').notNull(),
    claim: text('claim').notNull(),
    ...timestamps,
  },
  (table) => [primaryKey({ columns: [table.forecastId, table.newsId] })],
);
