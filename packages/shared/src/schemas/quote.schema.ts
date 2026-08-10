import { z } from 'zod';
import { marketDataSourceSchema, symbolSchema } from './source.schema';

/**
 * A point-in-time snapshot from a REST quote endpoint. Used by the polling
 * fallback on the price path and by the buy-recommendation price-surge check,
 * which needs same-day percent change.
 */
export const quoteSchema = z.object({
  symbol: symbolSchema,
  price: z.number().positive(),
  open: z.number().positive().nullable(),
  high: z.number().positive().nullable(),
  low: z.number().positive().nullable(),
  previousClose: z.number().positive().nullable(),
  /** Same-day change as a percentage, e.g. 2.5 for +2.5%. */
  percentChange: z.number().nullable(),
  volume: z.number().nonnegative().nullable(),
  /** Epoch milliseconds. */
  timestamp: z.number().int().positive(),
  source: marketDataSourceSchema,
});

export type Quote = z.infer<typeof quoteSchema>;
