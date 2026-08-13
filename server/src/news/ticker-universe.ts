import { readFile } from 'node:fs/promises';
import { z } from 'zod';

/** One tradable symbol and the company behind it. */
export const universeEntrySchema = z.object({
  symbol: z.string().min(1).max(10),
  name: z.string().default(''),
  exchange: z.string().optional(),
});

export const universeFileSchema = z.array(universeEntrySchema);

export type UniverseEntry = z.infer<typeof universeEntrySchema>;

/** Corporate suffixes that add nothing when matching a company name in prose. */
const NAME_NOISE =
  /\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|holdings?|group|the|class [a-c]|common stock|ordinary shares)\b/g;

/**
 * The set of symbols Artemis is willing to recognise in free text, plus a
 * company-name index for matching prose that never prints the ticker.
 *
 * Loaded from `TICKER_UNIVERSE_PATH`. When the file is missing the universe is
 * empty and the extractor degrades to cashtags only — deliberately, because a
 * bare-uppercase match without a universe to validate against turns every
 * acronym in a headline into a buy candidate.
 */
export class TickerUniverse {
  private readonly bySymbol = new Map<string, UniverseEntry>();
  private readonly byName = new Map<string, string>();

  constructor(entries: readonly UniverseEntry[] = []) {
    for (const entry of entries) {
      const symbol = entry.symbol.toUpperCase();
      this.bySymbol.set(symbol, { ...entry, symbol });

      // Name matching is restricted to major-exchange listings. OTC shells hold
      // most of the generic names in the universe ("DEFENCE HOLDINGS PLC",
      // "SEMICONDUCTOR HOLDINGS INC") and are almost never what a headline
      // using those words is about. They remain matchable by ticker or cashtag.
      if (!isNameMatchable(entry)) continue;

      const normalized = normalizeCompanyName(entry.name);
      if (isMatchableName(normalized) && !this.byName.has(normalized)) {
        this.byName.set(normalized, symbol);
      }
    }
  }

  get size(): number {
    return this.bySymbol.size;
  }

  get isEmpty(): boolean {
    return this.bySymbol.size === 0;
  }

  has(symbol: string): boolean {
    return this.bySymbol.has(symbol.toUpperCase());
  }

  get(symbol: string): UniverseEntry | undefined {
    return this.bySymbol.get(symbol.toUpperCase());
  }

  /** Company names, longest first, so "Palo Alto Networks" wins over "Palo". */
  get names(): [string, string][] {
    return [...this.byName.entries()].sort(
      ([left], [right]) => right.length - left.length,
    );
  }

  static async load(path: string): Promise<TickerUniverse> {
    const raw = await readFile(path, 'utf8');
    return new TickerUniverse(universeFileSchema.parse(JSON.parse(raw)));
  }
}

/** MIC codes for the venues whose listings get name matching. */
const MAJOR_EXCHANGES = new Set([
  'XNAS', // Nasdaq
  'XNYS', // NYSE
  'XASE', // NYSE American
  'ARCX', // NYSE Arca
  'BATS', // Cboe BZX
  'IEXG', // IEX
]);

/**
 * Whether an entry is listed on a venue Artemis is willing to act on.
 *
 * Entries with no exchange are allowed through, so a hand-written universe file
 * without MIC codes still works.
 */
export function isMajorListing(entry: UniverseEntry): boolean {
  return !entry.exchange || MAJOR_EXCHANGES.has(entry.exchange);
}

function isNameMatchable(entry: UniverseEntry): boolean {
  return isMajorListing(entry);
}

/**
 * Single-word company names that are ordinary English. Every one of these is a
 * real listing, which is the problem: "HERE GROUP LTD" normalises to "here" and
 * then matches "Here are the 2 big things to watch this week".
 */
const GENERIC_NAME_WORDS = new Set([
  'allied',
  'alliance',
  'american',
  'capital',
  'central',
  'community',
  'digital',
  'eastern',
  'energy',
  'enterprise',
  'enterprises',
  'financial',
  'freedom',
  'frontier',
  'future',
  'general',
  'global',
  'growth',
  'health',
  'heritage',
  'horizon',
  'income',
  'industries',
  'insurance',
  'international',
  'liberty',
  'market',
  'markets',
  'media',
  'mission',
  'national',
  'northern',
  'partners',
  'pioneer',
  'popular',
  'premier',
  'quality',
  'resources',
  'security',
  'service',
  'services',
  'solutions',
  'southern',
  'summit',
  'systems',
  'technologies',
  'technology',
  'united',
  'value',
  'victory',
  'vision',
  'western',
  'world',
]);

/**
 * Whether a normalised name is specific enough to match in free text.
 *
 * Multi-word names ("home depot", "advanced micro devices") are inherently
 * specific. Single words must be at least five characters and not ordinary
 * English — which loses genuine matches for companies actually named "Target"
 * or "Next", and that is the intended trade: a missed mention costs one data
 * point, a false one invents a buy candidate out of a stopword.
 */
export function isMatchableName(normalized: string): boolean {
  if (normalized.includes(' ')) return normalized.length >= 4;
  return normalized.length >= 5 && !GENERIC_NAME_WORDS.has(normalized);
}

export function normalizeCompanyName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[.,]/g, '')
    .replace(NAME_NOISE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
