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
});

export type Env = z.infer<typeof envSchema>;
