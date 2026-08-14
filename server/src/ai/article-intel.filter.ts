import { headlineFingerprint } from '@/news/headline-fingerprint';

// Re-exported so the AI layer's callers keep one import site for the reading
// filter. The implementation lives in `news/` because `NewsService` stamps the
// same fingerprint onto every row at ingest.
export {
  headlineFingerprint,
  normalizeHeadline,
} from '@/news/headline-fingerprint';

/** Why an article was not worth sending to a model. */
export type ReadingRejection =
  'too_short' | 'nothing_to_read' | 'duplicate_headline';

/** The parts of an article the decision depends on. */
export interface ReadingCandidate {
  headline: string;
  summary: string | null;
  /** Symbols the deterministic extractor already found in the text. */
  symbolCount: number;
}

/**
 * A headline shorter than this is a stub — a section label, a live-blog ping, a
 * truncated feed entry. There is nothing in it for a model to read.
 */
const MIN_HEADLINE_LENGTH = 24;

/**
 * Words that mean an article is about something *happening*, rather than about
 * the market in general.
 *
 * This list exists so an article can be read even when no symbol was extracted
 * from it, which is the whole point of the AI pass: "Contract manufacturer wins
 * $2bn order from unnamed hyperscaler" names no ticker and is exactly the kind
 * of article the deterministic extractor throws away.
 *
 * Kept short and boring on purpose. A long list matches everything, and a filter
 * that matches everything is not a filter — it is a bill.
 */
const CATALYST_PHRASES: readonly string[] = [
  'acquire',
  'acquisition',
  'approval',
  'approved',
  'backlog',
  'bankrupt',
  'beats',
  'buyback',
  'contract',
  'cuts guidance',
  'delisting',
  'dividend',
  'downgrade',
  'earnings',
  'fda',
  'forecast',
  'guidance',
  'halted',
  'investigation',
  'lawsuit',
  'layoff',
  'merger',
  'misses',
  'order',
  'outlook',
  'partnership',
  'patent',
  'raises',
  'recall',
  'restructuring',
  'settlement',
  'shortage',
  'stake',
  'subpoena',
  'takeover',
  'tariff',
  'upgrade',
  'warns',
];

/**
 * Whether an article is worth spending tokens on.
 *
 * Runs before any model call, and is the cheapest lever on cost in the whole
 * layer: the general-news feeds are dominated by stubs and by the same press
 * release rewritten by four wires, and reading those is pure waste.
 *
 * @param seenFingerprints fingerprints already read inside the dedup window.
 * @returns the reason to skip, or `undefined` when the article should be read.
 */
export function readingRejection(
  candidate: ReadingCandidate,
  seenFingerprints: ReadonlySet<string> = new Set(),
): ReadingRejection | undefined {
  const headline = candidate.headline.trim();
  if (headline.length < MIN_HEADLINE_LENGTH) return 'too_short';

  if (seenFingerprints.has(headlineFingerprint(headline))) {
    return 'duplicate_headline';
  }

  const text = `${headline} ${candidate.summary ?? ''}`;
  if (candidate.symbolCount === 0 && !hasCatalystPhrase(text)) {
    return 'nothing_to_read';
  }

  return undefined;
}

/** True when the text mentions something that actually happened. */
export function hasCatalystPhrase(text: string): boolean {
  const lowered = text.toLowerCase();
  return CATALYST_PHRASES.some((phrase) => lowered.includes(phrase));
}

/**
 * Splits a list into fixed-size chunks.
 *
 * One request per chunk instead of one per article is the second cost lever:
 * the instructions are the bulk of an extraction prompt, and sending them once
 * for twelve articles rather than twelve times is close to an order of magnitude.
 */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (size < 1) throw new Error(`chunk size must be positive, got ${size}`);

  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

/**
 * A rough token count, used to size a budget reservation before a call.
 *
 * Four characters per token is the usual English approximation and runs high for
 * the terse, ticker-dense prose in a headline — which is the direction an
 * estimate guarding a ceiling should err in.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
