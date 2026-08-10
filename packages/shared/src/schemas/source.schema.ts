import { z } from 'zod';

/**
 * Which upstream provider a datum came from. Downstream code should never
 * branch on this — it exists for provenance, logging and debugging. Behavioural
 * differences between providers belong in the adapter, not in consumers.
 */
export const marketDataSourceSchema = z.enum([
  'finnhub',
  'twelvedata',
  'fmp',
  'alpaca',
]);

export type MarketDataSource = z.infer<typeof marketDataSourceSchema>;

/**
 * A stock symbol as Artemis stores it: uppercase, no whitespace, at most the
 * 10 characters the `ticker.symbol` column allows.
 */
export const symbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(10)
  .transform((value) => value.toUpperCase());
