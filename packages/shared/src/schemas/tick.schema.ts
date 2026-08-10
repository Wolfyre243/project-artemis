import { z } from 'zod';
import { marketDataSourceSchema, symbolSchema } from './source.schema';

/**
 * A single normalized trade print. This is the hot-path datum: adapters convert
 * provider-specific payloads into this shape, and everything downstream (Redis
 * rolling windows, the rule engine) only ever sees this.
 */
export const tickSchema = z.object({
  symbol: symbolSchema,
  price: z.number().positive(),
  /** Trade size. Providers that do not report size send 0. */
  volume: z.number().nonnegative(),
  /** Epoch milliseconds, as reported by the provider. */
  timestamp: z.number().int().positive(),
  source: marketDataSourceSchema,
});

export type Tick = z.infer<typeof tickSchema>;
