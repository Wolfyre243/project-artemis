import type { SignalDirection } from '@artemis/shared';
import type { CatalystKind } from './schemas/article-intel.schema';

/**
 * One prior model reading of one article, as it concerns one symbol.
 *
 * Assembled by `CorroborationService` from `article_intel_symbol` joined back
 * through `article_intel` to `news`. Deliberately flat and free of database
 * types so the aggregation below stays a pure function.
 */
export interface CorroborationRow {
  newsId: string;
  headline: string;
  summary: string | null;
  url: string | null;
  publisherSlug: string | null;
  publisherName: string | null;
  /** Null on rows written before the column existed. */
  fingerprint: string | null;
  publishedAt: number;
  role: 'primary' | 'peer';
  direction: SignalDirection;
  /** The per-symbol confidence from the reading, 0-1. */
  symbolConfidence: number;
  catalyst: CatalystKind;
  sentiment: number;
}

/** One story, after its syndicated copies have been folded together. */
export interface CorroborationArticle {
  newsId: string;
  headline: string;
  summary: string | null;
  url: string | null;
  publisher: string | null;
  publishedAt: number;
  direction: SignalDirection;
  confidence: number;
  catalyst: CatalystKind;
  /** How many rows collapsed into this one. 1 means it was not syndicated. */
  copies: number;
}

export interface Corroboration {
  /**
   * Distinct story clusters. This, not the article count, is what "how many
   * sources agree" means here.
   */
  independentSources: number;
  /** Distinct publishers, for the message footer. Never used as the gate. */
  distinctPublishers: number;
  publishers: string[];
  /** Clusters whose reading points the same way as the stance under test. */
  agreeing: number;
  contradicting: number;
  /** `agreeing / (agreeing + contradicting)`; null when nothing is directional. */
  agreementRatio: number | null;
  catalystKinds: CatalystKind[];
  /** Age of the freshest cluster in hours; null when there are none. */
  freshestAgeHours: number | null;
  /** Cluster representatives, freshest first — the evidence block for the LLM. */
  articles: CorroborationArticle[];
}

export interface CorroborationOptions {
  now: number;
  /**
   * The direction the corroboration is being measured against. Agreement is
   * relative to a claim, so there is no meaningful count without one.
   */
  stance: SignalDirection;
}

const HOUR_MS = 60 * 60 * 1_000;

/**
 * Folds a symbol's recent readings into a count of *independent* sources.
 *
 * The distinction this function exists for: four wires carrying one press
 * release are four `news` rows, four mentions and four readings, but they are
 * one piece of evidence. Counting them as four is how a system talks itself
 * into an 80% confidence it has not earned. Grouping by normalised-headline
 * fingerprint collapses them back to one, and each cluster gets exactly one
 * vote.
 *
 * A null fingerprint (a row written before the column existed) becomes its own
 * singleton cluster. That is the conservative direction only for the counting —
 * it slightly over-counts sources on historic rows — which is why the backfill
 * script exists.
 *
 * Peers never vote. A read-through mention of a supplier is not a second
 * source's opinion of the company; it is the same opinion, once removed.
 */
export function computeCorroboration(
  rows: readonly CorroborationRow[],
  options: CorroborationOptions,
): Corroboration {
  const clusters = new Map<string, CorroborationRow[]>();
  const publishers = new Set<string>();

  for (const row of rows) {
    if (row.role !== 'primary') continue;

    const key = row.fingerprint ?? `id:${row.newsId}`;
    const bucket = clusters.get(key);
    if (bucket) bucket.push(row);
    else clusters.set(key, [row]);

    if (row.publisherName) publishers.add(row.publisherName);
  }

  const articles: CorroborationArticle[] = [];
  const catalysts = new Set<CatalystKind>();
  let agreeing = 0;
  let contradicting = 0;

  for (const bucket of clusters.values()) {
    // One vote per cluster, cast by its most confident reading. Taking the max
    // rather than the mean keeps a hedged rewrite from diluting the original.
    const representative = bucket.reduce((best, row) =>
      row.symbolConfidence > best.symbolConfidence ? row : best,
    );

    if (representative.direction === options.stance) agreeing += 1;
    else if (representative.direction !== 'neutral') contradicting += 1;

    catalysts.add(representative.catalyst);
    articles.push({
      newsId: representative.newsId,
      headline: representative.headline,
      summary: representative.summary,
      url: representative.url,
      publisher: representative.publisherName,
      publishedAt: representative.publishedAt,
      direction: representative.direction,
      confidence: representative.symbolConfidence,
      catalyst: representative.catalyst,
      copies: bucket.length,
    });
  }

  articles.sort((a, b) => b.publishedAt - a.publishedAt);

  const directional = agreeing + contradicting;
  const freshest = articles[0];

  return {
    independentSources: clusters.size,
    distinctPublishers: publishers.size,
    publishers: [...publishers],
    agreeing,
    contradicting,
    agreementRatio: directional === 0 ? null : agreeing / directional,
    catalystKinds: [...catalysts],
    freshestAgeHours: freshest
      ? Math.max(0, (options.now - freshest.publishedAt) / HOUR_MS)
      : null,
    articles,
  };
}

/**
 * The same folding, applied to a bare list of articles rather than to readings.
 *
 * The digest needs a deduplicated window of news but has no stance to measure
 * agreement against, so it wants the clustering without the voting.
 */
export function dedupeByFingerprint<
  T extends { newsId: string; fingerprint: string | null; publishedAt: number },
>(rows: readonly T[]): T[] {
  const seen = new Map<string, T>();

  for (const row of rows) {
    const key = row.fingerprint ?? `id:${row.newsId}`;
    const existing = seen.get(key);
    // Keep the earliest copy: the wire that ran it first is the one to cite.
    if (!existing || row.publishedAt < existing.publishedAt) seen.set(key, row);
  }

  return [...seen.values()].sort((a, b) => b.publishedAt - a.publishedAt);
}
