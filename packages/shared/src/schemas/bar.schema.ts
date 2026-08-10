import { z } from 'zod';
import { marketDataSourceSchema, symbolSchema } from './source.schema';

/** Bar intervals Artemis persists. Mirrors the `bar_interval` pgEnum. */
export const barIntervalSchema = z.enum(['1m', '5m', '1d']);

export type BarInterval = z.infer<typeof barIntervalSchema>;

/**
 * An OHLCV candle. Produced either by aggregating the Redis trade window (1m)
 * or by fetching history from an adapter (backfill for indicators such as RSI,
 * which needs at least `period + 1` closes before it returns a value).
 */
export const barSchema = z.object({
  symbol: symbolSchema,
  interval: barIntervalSchema,
  /** Epoch milliseconds at which this bar opened. */
  openTime: z.number().int().positive(),
  open: z.number().positive(),
  high: z.number().positive(),
  low: z.number().positive(),
  close: z.number().positive(),
  volume: z.number().nonnegative(),
  source: marketDataSourceSchema.nullable().default(null),
});

export type Bar = z.infer<typeof barSchema>;
