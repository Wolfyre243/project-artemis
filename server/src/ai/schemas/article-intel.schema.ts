import { z } from 'zod';
import { sectorSlugSchema, signalDirectionSchema } from '@artemis/shared';
import type { catalystKindEnum } from '@/db/schema';

/**
 * What the model is asked to return for one article.
 *
 * Server-local rather than in `packages/shared` because no client consumes it
 * yet; it moves there the day a dashboard renders it. `sectorSlugSchema` and
 * `signalDirectionSchema` are reused from the shared package on purpose — an AI
 * sector that did not match a discovery sector would silently never aggregate.
 *
 * Every field is either an enum, a bounded number or a hard-capped array. The
 * only free text is a short rationale, and nothing downstream parses it: it is
 * shown to a human and stored for audit. That is what keeps the extraction stage
 * cheap and its output usable as data.
 */
export const catalystKindSchema = z.enum([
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
] as const satisfies readonly (typeof catalystKindEnum.enumValues)[number][]);

export type CatalystKind = z.infer<typeof catalystKindSchema>;

export const intelSymbolSchema = z.object({
  /** Uppercase US ticker. Validated against the universe file afterwards. */
  symbol: z.string().min(1).max(10),
  direction: signalDirectionSchema,
  confidence: z.number().min(0).max(1),
});

export const intelThemeSchema = z.object({
  /** Short human phrase, e.g. "data centre buildout". Slugged deterministically. */
  label: z.string().min(3).max(60),
  strength: z.number().min(0).max(1),
});

/**
 * No `.default()` anywhere in this file, deliberately. A Zod default makes a
 * field optional on input and required on output, and `withStructuredOutput`
 * infers from the input side — so the two types diverge and the model's contract
 * stops matching the parsed value. Every field is required and nullability is
 * explicit instead, which is also what generates the cleaner JSON Schema.
 */
export const articleIntelSchema = z.object({
  /** Index into the batch this reading belongs to. */
  articleIndex: z.number().int().nonnegative(),
  catalyst: catalystKindSchema,
  /** Companies the article is about. Only these are eligible for admission. */
  primarySymbols: z.array(intelSymbolSchema).max(4),
  /** Read-through mentions — suppliers, competitors. Never admit on their own. */
  peerSymbols: z.array(z.string().min(1).max(10)).max(6),
  themes: z.array(intelThemeSchema).max(3),
  sector: sectorSlugSchema.nullable(),
  /** The model's own reading, -1 to 1. Never used as a rule input. */
  sentiment: z.number().min(-1).max(1),
  forwardLooking: z.boolean(),
  /** How far out the implication runs; null when the model would be guessing. */
  horizonDays: z.number().int().positive().max(3_650).nullable(),
  /** 0-1: how much this adds over what the feed has already said. */
  novelty: z.number().min(0).max(1),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(1).max(280),
});

export type ArticleIntel = z.infer<typeof articleIntelSchema>;

/**
 * The batch wrapper. A single object with one array, rather than a bare array,
 * because structured output is specified as a JSON Schema object and a top-level
 * array is not one.
 */
export const articleIntelBatchSchema = z.object({
  readings: z.array(articleIntelSchema).max(50),
});

export type ArticleIntelBatch = z.infer<typeof articleIntelBatchSchema>;

/**
 * The model's revised opinion of a ticker.
 *
 * `changed` is the model's own claim and is never trusted on its own — the
 * caller compares the scores and applies its own threshold before announcing
 * anything. It is asked for because a model that has to state whether its view
 * moved gives a more stable score than one that only emits a number.
 */
export const rerateSchema = z.object({
  aiScore: z.number().min(0).max(100),
  rating: z.enum(['strong_sell', 'sell', 'hold', 'buy', 'strong_buy']),
  confidence: z.number().min(0).max(1),
  changed: z.boolean(),
  thesis: z.string().min(1).max(600),
});

export type Rerate = z.infer<typeof rerateSchema>;
