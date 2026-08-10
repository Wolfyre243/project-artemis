import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  PORT: z.coerce.number().int().positive().default(3000),

  // Database and cache
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  
  // Telegram configs 
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_CHANNEL_ID: z.string().optional(),

  // Third Party APIs
  FINNHUB_API_KEY: z.string().optional(),
  TWELVEDATA_API_KEY: z.string().optional(),
  FMP_API_KEY: z.string().optional(),
  ALPACA_API_KEY: z.string().optional(),
  ALPACA_SECRET_KEY: z.string().optional(),

  // AI API Keys
  OPENAI_API_KEY: z.string().optional(),
  VOYAGE_API_KEY: z.string().optional(),

  WATCHLIST: z.string().optional(),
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
  BUY_RECOMMENDATION_KEYWORDS: z.string().optional(),
  TICKER_UNIVERSE_PATH: z.string().optional(),
  BUY_RECOMMENDATION_PRICE_SURGE_THRESHOLD: z.coerce
    .number()
    .nonnegative()
    .optional(),
});

export type Env = z.infer<typeof envSchema>;
