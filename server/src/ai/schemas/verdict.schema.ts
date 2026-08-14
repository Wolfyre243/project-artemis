import { z } from 'zod';
import { signalDirectionSchema } from '@artemis/shared';

/**
 * What the model returns when it is asked to make a call on a symbol.
 *
 * Two things separate this from the reading schema it replaces. First, every
 * claim is *cited*: `supporting` and `contradicting` point at indices in the
 * evidence block the model was shown, and a citation that does not resolve is
 * dropped by `validateVerdict` before it can count toward anything. Second, the
 * verdict is *falsifiable* — it commits to a direction, a size and a horizon,
 * which is what makes it gradeable later.
 *
 * The same `.default()`-free rule as `article-intel.schema.ts` applies: a Zod
 * default makes a field optional on input and required on output, and
 * `withStructuredOutput` infers from the input side.
 */
export const verdictCitationSchema = z.object({
  /** Index into the evidence block. Verified against it, never trusted. */
  articleIndex: z.number().int().nonnegative(),
  stance: signalDirectionSchema,
  /** The specific thing this article establishes, in one clause. */
  claim: z.string().min(1).max(160),
});

export type VerdictCitation = z.infer<typeof verdictCitationSchema>;

/**
 * Horizons are a closed set rather than a free integer so that hit rates
 * aggregate. Twenty forecasts at nineteen different horizons cannot be scored
 * against each other; twenty at three can.
 */
export const horizonDaysSchema = z.union([
  z.literal(1),
  z.literal(5),
  z.literal(20),
]);

export const verdictSchema = z.object({
  stance: signalDirectionSchema,
  /** 0-100 on the same scale as the rule score. 50 means no opinion. */
  aiScore: z.number().min(0).max(100),
  rating: z.enum(['strong_sell', 'sell', 'hold', 'buy', 'strong_buy']),
  confidence: z.number().min(0).max(1),
  /** Where it is headed, in percent. Null when the model would be guessing. */
  expectedMovePercent: z.number().min(-100).max(100).nullable(),
  horizonDays: horizonDaysSchema,
  supporting: z.array(verdictCitationSchema).max(6),
  /**
   * Asked for explicitly. A model that must name what would make it wrong
   * produces a steadier score than one that only argues its own side, and the
   * count feeds the contradiction check.
   */
  contradicting: z.array(verdictCitationSchema).max(4),
  keyRisk: z.string().min(1).max(200),
  thesis: z.string().min(1).max(400),
});

export type Verdict = z.infer<typeof verdictSchema>;

/** One article the model ranked as mattering, inside a digest window. */
export const rankedArticleSchema = z.object({
  articleIndex: z.number().int().nonnegative(),
  importance: z.number().min(0).max(1),
  /** Why it matters, one clause. */
  why: z.string().min(1).max(120),
  symbols: z.array(z.string().min(1).max(10)).max(4),
});

export const digestPredictionSchema = z.object({
  symbol: z.string().min(1).max(10),
  stance: signalDirectionSchema,
  expectedMovePercent: z.number().min(-100).max(100).nullable(),
  horizonDays: horizonDaysSchema,
  confidence: z.number().min(0).max(1),
  /** Which of the window's articles support this call. */
  articleIndexes: z.array(z.number().int().nonnegative()).max(4),
  reasoning: z.string().min(1).max(200),
});

/**
 * The model's reading of one digest window.
 *
 * `ranked` is structured rather than prose so the ranking can be checked: an
 * index outside the block is dropped, and the headline, publisher and URL that
 * finally reach Telegram are read from our own `news` rows by index. The model
 * chooses what mattered; it never supplies the link.
 */
export const windowDigestSchema = z.object({
  /** What actually happened this window. Refers to articles as [n]. */
  summary: z.string().min(1).max(700),
  ranked: z.array(rankedArticleSchema).max(8),
  /** Hourly only. The interval digest is asked for an empty array. */
  predictions: z.array(digestPredictionSchema).max(3),
});

export type WindowDigest = z.infer<typeof windowDigestSchema>;
export type RankedArticle = z.infer<typeof rankedArticleSchema>;
export type DigestPrediction = z.infer<typeof digestPredictionSchema>;
