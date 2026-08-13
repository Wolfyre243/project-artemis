import type { SignalDirection } from '@artemis/shared';
import { isMajorListing, type UniverseEntry } from '@/news/ticker-universe';
import type { ArticleIntel } from './schemas/article-intel.schema';

/**
 * The lookup a validated reading is checked against. An interface rather than
 * `TickerUniverse` itself so this stays a pure function with no filesystem or
 * Nest container behind it — `TickerUniverse` satisfies it structurally.
 */
export interface SymbolLookup {
  get(symbol: string): UniverseEntry | undefined;
}

export interface ValidatedSymbol {
  symbol: string;
  role: 'primary' | 'peer';
  direction: SignalDirection;
  confidence: number;
  /** Company name from the universe file, for the admission message. */
  name: string | null;
  exchange: string | null;
}

export interface ValidatedTheme {
  slug: string;
  label: string;
  strength: number;
}

/** One reading, after everything unverifiable has been removed from it. */
export interface ValidatedIntel {
  articleIndex: number;
  catalyst: ArticleIntel['catalyst'];
  sector: ArticleIntel['sector'];
  sentiment: number;
  forwardLooking: boolean;
  horizonDays: number | null;
  novelty: number;
  confidence: number;
  rationale: string;
  symbols: ValidatedSymbol[];
  themes: ValidatedTheme[];
  /** Symbols the model named that do not exist, kept for logging. */
  droppedSymbols: string[];
}

/**
 * Reduces a model reading to the part that can be checked.
 *
 * This is the guardrail that makes direct AI admission safe. The model decides
 * *which* symbol an article is about; it does not get to decide that a symbol
 * exists. Anything absent from the generated ticker universe, or listed
 * somewhere Artemis will not act on, is dropped here — before admission, before
 * a ticker row, before a Telegram message. A hallucinated ticker therefore
 * cannot reach the universe no matter how confident the model was.
 *
 * Nothing here throws. A reading whose every symbol was dropped is still
 * returned, because its theme and sentiment remain usable for theme momentum
 * even though it can admit nothing.
 */
export function validateIntel(
  intel: ArticleIntel,
  lookup: SymbolLookup,
): ValidatedIntel {
  const symbols = new Map<string, ValidatedSymbol>();
  const dropped: string[] = [];

  // Primaries first: a symbol named as both primary and peer is a primary, and
  // inserting in this order means the later peer entry cannot overwrite it.
  for (const candidate of intel.primarySymbols) {
    const resolved = resolve(candidate.symbol, lookup);
    if (!resolved) {
      dropped.push(candidate.symbol.toUpperCase());
      continue;
    }

    symbols.set(resolved.symbol, {
      symbol: resolved.symbol,
      role: 'primary',
      direction: candidate.direction,
      confidence: clamp(candidate.confidence, 0, 1),
      name: resolved.name || null,
      exchange: resolved.exchange ?? null,
    });
  }

  for (const raw of intel.peerSymbols) {
    const resolved = resolve(raw, lookup);
    if (!resolved) {
      dropped.push(raw.toUpperCase());
      continue;
    }
    if (symbols.has(resolved.symbol)) continue;

    symbols.set(resolved.symbol, {
      symbol: resolved.symbol,
      role: 'peer',
      // A peer has no direction of its own in the article; inheriting the
      // article's sentiment sign would be inventing a claim it did not make.
      direction: 'neutral',
      // Peers are read-through, so their confidence is the article's, capped.
      confidence: clamp(intel.confidence * 0.5, 0, 1),
      name: resolved.name || null,
      exchange: resolved.exchange ?? null,
    });
  }

  const themes = new Map<string, ValidatedTheme>();
  for (const theme of intel.themes) {
    const slug = themeSlug(theme.label);
    if (slug.length < 3 || themes.has(slug)) continue;
    themes.set(slug, {
      slug,
      label: theme.label.trim(),
      strength: clamp(theme.strength, 0, 1),
    });
  }

  return {
    articleIndex: intel.articleIndex,
    catalyst: intel.catalyst,
    sector: intel.sector,
    sentiment: clamp(intel.sentiment, -1, 1),
    forwardLooking: intel.forwardLooking,
    horizonDays: intel.horizonDays,
    novelty: clamp(intel.novelty, 0, 1),
    confidence: clamp(intel.confidence, 0, 1),
    rationale: intel.rationale.trim(),
    symbols: [...symbols.values()],
    themes: [...themes.values()],
    droppedSymbols: [...new Set(dropped)],
  };
}

/**
 * Whether a validated symbol may be admitted to the universe on its own.
 *
 * The threshold is inclusive: a reading at exactly the configured confidence
 * clears it. Bullish-only and forward-looking-only by design — the AI's job here
 * is to find something to buy before the price moves, and a bearish read on a
 * symbol Artemis does not track has nothing to act on.
 */
export function isAdmissible(
  intel: ValidatedIntel,
  symbol: ValidatedSymbol,
  minimumConfidence: number,
): boolean {
  return (
    symbol.role === 'primary' &&
    symbol.direction === 'bullish' &&
    intel.forwardLooking &&
    intel.confidence >= minimumConfidence &&
    symbol.confidence >= minimumConfidence
  );
}

/**
 * A stable slug for a theme label.
 *
 * The model names themes in free text, so "AI data-centre buildout" and "AI data
 * centre build out" arrive as different strings for the same idea. Slugging
 * collapses them onto one `theme` row, which is what makes momentum measurable
 * at all — counting two spellings separately halves every rate.
 */
export function themeSlug(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
}

function resolve(
  symbol: string,
  lookup: SymbolLookup,
): UniverseEntry | undefined {
  const normalized = symbol.trim().toUpperCase();
  if (normalized.length === 0) return undefined;

  const entry = lookup.get(normalized);
  if (!entry) return undefined;

  return isMajorListing(entry) ? entry : undefined;
}

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}
