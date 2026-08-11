import { z } from 'zod';
import { marketDataSourceSchema, symbolSchema } from './source.schema';

/**
 * The eleven GICS sectors, plus `unknown` for symbols whose classification
 * could not be resolved. Mirrors the `sector.slug` values the seed writes —
 * discovery classifies into these slugs, so the two must stay in step.
 */
export const sectorSlugSchema = z.enum([
  'technology',
  'healthcare',
  'financials',
  'consumer-discretionary',
  'consumer-staples',
  'energy',
  'industrials',
  'materials',
  'real-estate',
  'utilities',
  'communication-services',
  'unknown',
]);

export type SectorSlug = z.infer<typeof sectorSlugSchema>;

/**
 * A symbol surfaced by a screener, movers list or most-active list, normalised
 * across providers.
 *
 * Almost every field beyond the symbol is nullable on purpose: a movers
 * endpoint knows the price and the move but nothing about market cap, while a
 * fundamentals screener knows the sector but not the intraday volume. The
 * filter is written to treat a missing value as "unproven" rather than
 * substituting a default, which is the same discipline the indicators follow
 * when they return `null` instead of guessing.
 */
export const screenerCandidateSchema = z.object({
  symbol: symbolSchema,
  price: z.number().positive().nullable().default(null),
  /** Same-day change as a percentage, e.g. 2.5 for +2.5%. */
  percentChange: z.number().nullable().default(null),
  /** Volume so far today. */
  volume: z.number().nonnegative().nullable().default(null),
  /** Average daily volume, the denominator for relative volume. */
  avgVolume: z.number().nonnegative().nullable().default(null),
  marketCap: z.number().nonnegative().nullable().default(null),
  /** Provider's own sector string, before it is mapped to a `SectorSlug`. */
  sector: z.string().nullable().default(null),
  industry: z.string().nullable().default(null),
  exchange: z.string().nullable().default(null),
  name: z.string().nullable().default(null),
  source: marketDataSourceSchema,
});

export type ScreenerCandidate = z.infer<typeof screenerCandidateSchema>;

/**
 * Company classification and size. Fetched separately from the screener
 * because the movers endpoints do not carry it, and sector is what the
 * per-sector quota is enforced on.
 */
export const companyProfileSchema = z.object({
  symbol: symbolSchema,
  name: z.string().nullable().default(null),
  sector: z.string().nullable().default(null),
  industry: z.string().nullable().default(null),
  exchange: z.string().nullable().default(null),
  marketCap: z.number().nonnegative().nullable().default(null),
  avgVolume: z.number().nonnegative().nullable().default(null),
  source: marketDataSourceSchema,
});

export type CompanyProfile = z.infer<typeof companyProfileSchema>;

/**
 * How a whole sector moved, market-wide, over one session.
 *
 * This is the authoritative version of the number the discovery filter needs.
 * Aggregating the scan's own results gives a badly biased estimate — a movers
 * list over-represents symbols that are already moving, by construction — while
 * this is computed across every listing in the sector.
 *
 * `averagePercentChange` is *signed*, and that matters: it measures the
 * sector's drift, i.e. how much of a member's move is simply beta. It is not a
 * dispersion measure, because the averaging cancels opposing moves out.
 */
export const sectorPerformanceSchema = z.object({
  /** Provider's sector name, before mapping to a `SectorSlug`. */
  sector: z.string(),
  /** Signed average change as a percentage, e.g. -1.4 for a sector down 1.4%. */
  averagePercentChange: z.number(),
  /** `YYYY-MM-DD` the snapshot describes. */
  date: z.string(),
  source: marketDataSourceSchema,
});

export type SectorPerformance = z.infer<typeof sectorPerformanceSchema>;
