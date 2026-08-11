/**
 * Sector aggregates — pure, so the "is this move actually unusual" question can
 * be tested without a database or a provider.
 *
 * The point of these numbers is context. A 4% move means something very
 * different in utilities than in biotech, and a scanner that ranks on the raw
 * percentage will fill every slot with whichever sector is naturally the most
 * volatile. Comparing each candidate against its own sector's median is what
 * keeps the hunt spread across industries.
 */

/** One symbol's contribution to its sector's aggregate. */
export interface SectorSample {
  symbol: string;
  /** Same-day change as a percentage. Null when the provider did not say. */
  percentChange: number | null;
  /** Volume today against the symbol's own average. Null when unknown. */
  relativeVolume: number | null;
}

export interface SectorStats {
  /**
   * Median of |percentChange| across the sample — a *dispersion* measure, and
   * the denominator the filter divides by. Null when unusable.
   */
  medianAbsPercentChange: number | null;
  /**
   * Signed market-wide average change — a *drift* measure, sourced from the
   * provider rather than from the scan sample. A candidate up 6% in a sector
   * up 5% has moved 1% of its own accord; subtracting this is what separates
   * stock-specific action from sector beta.
   */
  averagePercentChange: number | null;
  medianRelativeVolume: number | null;
  /** Symbols that contributed at least one usable number. */
  sampleSize: number;
}

/**
 * Aggregates one sector's sample.
 *
 * Returns `null` medians rather than a guess when there is too little to go on,
 * mirroring how the indicators refuse to have an opinion on thin history. The
 * caller is expected to fall back to an absolute threshold in that case, not to
 * substitute a zero — a zero median would make *every* move look infinitely
 * unusual and admit the entire sector.
 */
export function computeSectorStats(
  samples: readonly SectorSample[],
  minSampleSize: number,
  averagePercentChange: number | null = null,
): SectorStats {
  const moves = samples
    .map((sample) => sample.percentChange)
    .filter(isFiniteNumber)
    .map(Math.abs);

  const volumes = samples
    .map((sample) => sample.relativeVolume)
    .filter(isFiniteNumber)
    .filter((value) => value > 0);

  return {
    medianAbsPercentChange:
      moves.length >= minSampleSize ? median(moves) : null,
    // Passed through rather than derived: this comes from a market-wide
    // provider figure, not from the scan's biased sample.
    averagePercentChange,
    medianRelativeVolume:
      volumes.length >= minSampleSize ? median(volumes) : null,
    sampleSize: samples.length,
  };
}

/**
 * Groups samples by sector slug and aggregates each group independently.
 * Symbols whose sector could not be resolved are grouped under `unknown`, not
 * dropped — an unclassified sample is still evidence about the market.
 */
export function computeStatsBySector(
  samples: ReadonlyMap<string, readonly SectorSample[]>,
  minSampleSize: number,
): Map<string, SectorStats> {
  const stats = new Map<string, SectorStats>();
  for (const [slug, group] of samples) {
    stats.set(slug, computeSectorStats(group, minSampleSize));
  }
  return stats;
}

/**
 * Median rather than mean: a single symbol up 300% on a buyout rumour would
 * drag a mean far enough to hide every other move in the sector, which is
 * exactly the day the scanner most needs to work.
 */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) return sorted[middle] ?? null;

  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  if (lower === undefined || upper === undefined) return null;
  return (lower + upper) / 2;
}

function isFiniteNumber(value: number | null): value is number {
  return value !== null && Number.isFinite(value);
}
