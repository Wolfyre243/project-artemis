import { z } from 'zod';

/**
 * Env vars arrive as strings, so `z.coerce.boolean()` is unusable here — it
 * turns the string 'false' into `true`.
 */
const booleanFromEnv = (defaultValue: boolean) =>
  z
    .enum(['true', 'false'])
    .default(defaultValue ? 'true' : 'false')
    .transform((value) => value === 'true');

/**
 * A blank env var ("KEY=" in a .env file) is not the same as an absent one to
 * Zod, but it means the same thing to us: treat both as unset, so `?? default`
 * behaves as expected downstream.
 */
const optionalString = () =>
  z
    .string()
    .trim()
    .optional()
    .transform((value) => (value ? value : undefined));

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),

  // Database and cache
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),

  // Telegram configs
  TELEGRAM_BOT_TOKEN: optionalString(),
  TELEGRAM_CHANNEL_ID: optionalString(),

  // Third Party APIs
  FINNHUB_API_KEY: optionalString(),
  TWELVEDATA_API_KEY: optionalString(),
  FMP_API_KEY: optionalString(),
  ALPACA_API_KEY: optionalString(),
  ALPACA_SECRET_KEY: optionalString(),

  // AI API Keys
  OPENAI_API_KEY: optionalString(),
  VOYAGE_API_KEY: optionalString(),

  WATCHLIST: optionalString(),
  BUY_RECOMMENDATION_WINDOW_MINUTES: z.coerce
    .number()
    .int()
    .positive()
    .optional(),
  BUY_RECOMMENDATION_MENTION_THRESHOLD: z.coerce
    .number()
    .int()
    .positive()
    .optional(),
  BUY_RECOMMENDATION_KEYWORDS: optionalString(),
  TICKER_UNIVERSE_PATH: optionalString(),
  BUY_RECOMMENDATION_PRICE_SURGE_THRESHOLD: z.coerce
    .number()
    .nonnegative()
    .optional(),

  // Provider rate limits, expressed per minute. Defaults match the free tiers:
  // Finnhub allows 60 calls/min; Twelve Data allows 8 credits/min (800/day).
  FINNHUB_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(60),
  TWELVEDATA_RATE_LIMIT_PER_MINUTE: z.coerce
    .number()
    .int()
    .positive()
    .default(8),
  /** Alpaca's free tier allows 200/min; stay just under it. */
  ALPACA_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(190),
  ALPACA_DATA_BASE_URL: z.string().url().default('https://data.alpaca.markets'),
  FMP_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(10),
  /**
   * FMP's free tier is a daily quota, not a per-minute one, so the per-minute
   * bucket alone cannot protect it. The adapter tracks a day-scoped counter in
   * Redis and refuses once this is reached.
   */
  FMP_DAILY_REQUEST_BUDGET: z.coerce.number().int().positive().default(200),
  HTTP_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  HTTP_MAX_RETRIES: z.coerce.number().int().nonnegative().default(3),

  // Ingestion
  ENABLE_WEBSOCKET: booleanFromEnv(true),
  QUOTE_POLL_INTERVAL_SECONDS: z.coerce.number().int().positive().default(60),
  NEWS_POLL_INTERVAL_SECONDS: z.coerce.number().int().positive().default(300),
  /** How long without a tick before the REST poller takes over as price source. */
  TICK_STALENESS_SECONDS: z.coerce.number().int().positive().default(120),
  /** When false, price rules only evaluate during the regular session. */
  EVALUATE_OUTSIDE_REGULAR_SESSION: booleanFromEnv(false),

  // Notification volume. Signals are always persisted and always reach the
  // digests; these control only how much of that arrives as its own message.
  /**
   * `digest` sends template-tier signals to the digests only; `individual`
   * restores a Telegram message per rule fire. The cooldown gate is per
   * (symbol, rule), so `individual` means five rules on one symbol is five
   * messages — which is why `digest` is the default.
   */
  ALERT_TEMPLATE_MODE: z.enum(['digest', 'individual']).default('digest'),
  /**
   * A floor under *all* symbol-scoped Telegram traffic, across every rule and
   * every AI path. The per-rule cooldown cannot see the other rules; this can.
   */
  NOTIFY_SYMBOL_COOLDOWN_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(1_800),
  /** Cadence of the short digest. */
  DIGEST_INTERVAL_MINUTES: z.coerce.number().int().positive().default(15),
  /** Movers listed in the hourly digest before it truncates. */
  DIGEST_MAX_MOVES: z.coerce.number().int().positive().default(5),

  // Redis retention. Each rolling window is trimmed to these bounds on write,
  // so no key grows without limit.
  STATE_TRADE_WINDOW_SECONDS: z.coerce.number().int().positive().default(3_600),
  STATE_NEWS_WINDOW_SECONDS: z.coerce.number().int().positive().default(86_400),
  STATE_MENTION_WINDOW_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(86_400),
  /** Bars kept per symbol per interval; RSI(14) needs at least 15. */
  STATE_BAR_HISTORY_LIMIT: z.coerce.number().int().positive().default(240),

  // Universe. `WATCHLIST` above is now a seed rather than the whole universe:
  // it defines which symbols are pinned to stream slots and never demoted.
  /**
   * Ceiling on live WebSocket subscriptions. Finnhub's free tier caps around
   * 50 and does not report the limit, so exceeding it fails silently — this is
   * the guard, and it is a config value precisely so a lower real cap needs no
   * code change.
   */
  STREAM_MAX_SYMBOLS: z.coerce.number().int().positive().default(50),
  /** Ceiling on symbols covered by the bulk REST snapshot poller. */
  POLL_MAX_SYMBOLS: z.coerce.number().int().positive().default(150),
  UNIVERSE_REFRESH_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(60),
  /** How often the live subscription set is diffed against the universe. */
  STREAM_RECONCILE_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(120),

  // Discovery. Setting DISCOVERY_ENABLED=false restores the pre-discovery
  // behaviour exactly: no scans, no candidates, watchlist-only ingestion.
  DISCOVERY_ENABLED: booleanFromEnv(true),
  DISCOVERY_SCAN_INTERVAL_SECONDS: z.coerce
    .number()
    .int()
    .positive()
    .default(900),
  /** Liquidity floors. Below these a "signal" is usually just a wide spread. */
  DISCOVERY_MIN_PRICE: z.coerce.number().nonnegative().default(3),
  DISCOVERY_MIN_AVG_VOLUME: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(500_000),
  DISCOVERY_MIN_MARKET_CAP: z.coerce
    .number()
    .int()
    .nonnegative()
    .default(300_000_000),
  /**
   * A candidate must move this many times its sector's median absolute move to
   * be admitted. Sector-relative by design: 4% in utilities is extraordinary,
   * 4% in biotech is Tuesday.
   */
  DISCOVERY_SECTOR_RELATIVE_MULTIPLIER: z.coerce
    .number()
    .positive()
    .default(2.0),
  /** Fallback absolute move threshold when a sector sample is too small. */
  DISCOVERY_ABSOLUTE_MOVE_THRESHOLD: z.coerce.number().positive().default(5.0),
  /** Minimum sample before a sector median is trusted rather than ignored. */
  SECTOR_MIN_SAMPLE_SIZE: z.coerce.number().int().positive().default(5),
  /**
   * Cap on uncached company-profile lookups per scan. FMP's profile endpoint
   * takes one symbol per request against a ~250/day budget, so an uncapped
   * scan would spend the whole day in a single pass.
   */
  DISCOVERY_MAX_PROFILE_LOOKUPS_PER_SCAN: z.coerce
    .number()
    .int()
    .positive()
    .default(15),
  /**
   * Discovered tickers alert only once their score clears this. Watchlist
   * tickers are unaffected — the bar is higher for symbols nobody asked for.
   */
  DISCOVERY_ALERT_SCORE_THRESHOLD: z.coerce
    .number()
    .min(0)
    .max(100)
    .default(70),
  /** Score at which a candidate earns a live stream slot. */
  DISCOVERY_PROMOTION_SCORE: z.coerce.number().min(0).max(100).default(80),
  /** A candidate that has produced no signal in this long goes dormant. */
  DISCOVERY_CANDIDATE_TTL_HOURS: z.coerce.number().int().positive().default(48),

  // AI layer (Phase 2). AI_ENABLED=false restores Phase 1 exactly: no workers
  // registered, no jobs enqueued, `ai`-tier signals take the template path.
  AI_ENABLED: booleanFromEnv(false),
  /** Extraction and re-rating. Cheap by default; these are structured calls. */
  AI_CHAT_MODEL: z.string().min(1).default('gpt-4o-mini'),
  /** Separate from the chat model so prose quality can be bought on its own. */
  AI_DIGEST_MODEL: z.string().min(1).default('gpt-4o-mini'),
  AI_EMBEDDING_MODEL: z.string().min(1).default('text-embedding-3-small'),
  /** Per-call ceiling. A timeout routes to the fallback, it is not an error. */
  AI_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  /**
   * Hard daily token ceiling, tracked in Redis for the same reason the FMP
   * request budget is: a restart loop is exactly when a budget is most easily
   * burned, and an in-process counter resets with the process.
   */
  AI_DAILY_TOKEN_BUDGET: z.coerce.number().int().positive().default(2_000_000),
  /** Articles per LLM request. Batching is the single largest cost saving. */
  AI_ARTICLE_BATCH_SIZE: z.coerce.number().int().positive().default(12),
  AI_MAX_ARTICLES_PER_PASS: z.coerce.number().int().positive().default(60),
  /** Mirrors EVALUATE_OUTSIDE_REGULAR_SESSION; overnight wire noise is cheap to skip. */
  AI_ANALYZE_OUTSIDE_SESSION: booleanFromEnv(false),
  /**
   * Model confidence a candidate must reach to be worth a verdict call.
   *
   * This is a *pre-filter*, not the admission bar. It decides whether a symbol
   * is worth spending a corroboration query and one LLM call on; whether it is
   * actually admitted is decided afterwards by AI_CONVICTION_THRESHOLD, which
   * weighs the model's self-report against evidence the model does not control.
   */
  AI_ADMISSION_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.6),
  AI_MAX_ADMISSIONS_PER_SCAN: z.coerce.number().int().positive().default(5),
  AI_MAX_ADMISSIONS_PER_DAY: z.coerce.number().int().positive().default(20),
  /** Score points between the deterministic and AI reads that count as drastic. */
  AI_RERATE_SCORE_DELTA: z.coerce.number().positive().default(15),
  AI_MAX_RERATES_PER_HOUR: z.coerce.number().int().positive().default(6),
  /** Article-rate z-score at which a theme counts as emerging. */
  AI_THEME_MOMENTUM_Z: z.coerce.number().positive().default(2.0),
  /** A theme naming one symbol is a company, not a trend. */
  AI_THEME_MIN_SYMBOLS: z.coerce.number().int().positive().default(3),
  /** How many similar past events are retrieved as digest context. */
  AI_RAG_TOP_K: z.coerce.number().int().positive().default(4),

  // Conviction. The composite bar an AI judgment must clear before it reaches
  // Telegram or writes a rating. Deliberately not the model's own confidence:
  // see `ai/conviction.ts` for what the other five factors are.
  AI_CONVICTION_THRESHOLD: z.coerce.number().min(0).max(1).default(0.8),
  /**
   * Distinct story clusters required before a call may be made. Syndicated
   * copies of one press release collapse to one, so this is genuinely "how
   * many newsrooms independently thought this was worth writing".
   */
  AI_MIN_INDEPENDENT_SOURCES: z.coerce.number().int().positive().default(3),
  /** Citations that must survive being checked against the evidence block. */
  AI_MIN_CITATIONS: z.coerce.number().int().positive().default(2),
  /** How far back corroborating articles are gathered. */
  AI_CORROBORATION_WINDOW_HOURS: z.coerce.number().int().positive().default(48),
  /** Hours after which the freshness factor has halved. */
  AI_CORROBORATION_HALF_LIFE_HOURS: z.coerce.number().positive().default(12),
  /** Articles placed in a verdict's evidence block. */
  AI_VERDICT_MAX_ARTICLES: z.coerce.number().int().positive().default(8),
  /** Graded forecasts needed before a hit rate is allowed to scale anything. */
  AI_CALIBRATION_MIN_SAMPLES: z.coerce.number().int().positive().default(20),
  AI_CALIBRATION_LOOKBACK_DAYS: z.coerce.number().int().positive().default(90),

  // AI-written digests.
  /** Articles placed in a digest's evidence block. */
  AI_DIGEST_MAX_ARTICLES: z.coerce.number().int().positive().default(20),
  /** Ranked articles printed in a digest. */
  DIGEST_MAX_RANKED: z.coerce.number().int().positive().default(5),
  /** When false, the hourly digest summarises but makes no calls. */
  AI_DIGEST_PREDICTIONS: booleanFromEnv(true),
});

export type Env = z.infer<typeof envSchema>;
