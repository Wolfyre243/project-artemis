import { z } from 'zod';
import { symbolSchema } from './source.schema';

/** Mirrors the `signal_direction` pgEnum. */
export const signalDirectionSchema = z.enum(['bullish', 'bearish', 'neutral']);

export type SignalDirection = z.infer<typeof signalDirectionSchema>;

/**
 * Which ingestion door produced the signal. Mirrors the `signal_source_path`
 * pgEnum. The rule engine does not branch on this; it exists so the decision
 * engine and backtesting can tell the paths apart after the fact.
 */
export const signalSourcePathSchema = z.enum(['price', 'news']);

export type SignalSourcePath = z.infer<typeof signalSourcePathSchema>;

/**
 * The values that tripped a rule, kept alongside the signal so an alert can be
 * rendered — and a past decision audited — without recomputing anything.
 */
export const signalMetricsSchema = z.record(
  z.string(),
  z.union([z.number(), z.string(), z.boolean(), z.null()]),
);

export type SignalMetrics = z.infer<typeof signalMetricsSchema>;

/**
 * A durable rule trigger. Written for every trigger regardless of path, and the
 * only thing the (Phase 3) decision engine is allowed to read — it must never
 * consume AI-generated text.
 */
export const signalSchema = z.object({
  id: z.string().uuid(),
  symbol: symbolSchema,
  ruleId: z.string().uuid(),
  /** ISO 8601 with timezone. */
  triggeredAt: z.string(),
  direction: signalDirectionSchema,
  sourcePath: signalSourcePathSchema,
  metrics: signalMetricsSchema,
  /** `{symbol}:{ruleId}:{bucket}` — what the cooldown gate keyed on. */
  dedupKey: z.string().min(1),
});

export type Signal = z.infer<typeof signalSchema>;
