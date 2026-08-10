import { normalizeCompanyName, TickerUniverse } from './ticker-universe';

/**
 * Uppercase tokens that look like tickers but are almost never meant as one in
 * a headline. Every entry here is also a real listed symbol, which is exactly
 * why the list is needed: without it, "US GDP data" and "AI stocks rally"
 * become buy candidates.
 */
const STOPWORDS = new Set([
  'A',
  'AI',
  'ALL',
  'AN',
  'AND',
  'ARE',
  'AS',
  'AT',
  'BE',
  'BIG',
  'BUY',
  'BY',
  'CAN',
  'CEO',
  'CFO',
  'CPI',
  'DD',
  'EPS',
  'ETF',
  'EU',
  'EV',
  'FED',
  'FOR',
  'GDP',
  'GO',
  'HAS',
  'IF',
  'IN',
  'IPO',
  'IS',
  'IT',
  'ITS',
  'M&A',
  'NEW',
  'NEWS',
  'NOW',
  'OF',
  'ON',
  'OR',
  'OUT',
  'PM',
  'POST',
  'RE',
  'SEC',
  'SO',
  'THE',
  'TO',
  'UK',
  'UP',
  'US',
  'USA',
  'WHO',
  'Q1',
  'Q2',
  'Q3',
  'Q4',
]);

/** `$AAPL` — an explicit cashtag, the least ambiguous form. */
const CASHTAG = /\$([A-Za-z]{1,5})\b/g;

/** A bare uppercase run, only trusted when the universe confirms it. */
const BARE_TICKER = /\b([A-Z]{2,5})\b/g;

export interface ExtractionResult {
  symbols: string[];
  /** How each symbol was found, for debugging false positives. */
  matches: { symbol: string; via: 'cashtag' | 'ticker' | 'name' }[];
}

/**
 * Pulls US equity symbols out of a headline and summary.
 *
 * Precision is preferred over recall throughout: a missed mention costs one
 * data point, a false one creates a buy recommendation for a company that was
 * never discussed.
 */
export function extractSymbols(
  text: string,
  universe: TickerUniverse,
): ExtractionResult {
  const matches: ExtractionResult['matches'] = [];
  const seen = new Set<string>();

  const add = (symbol: string, via: 'cashtag' | 'ticker' | 'name'): void => {
    const upper = symbol.toUpperCase();
    if (seen.has(upper)) return;
    seen.add(upper);
    matches.push({ symbol: upper, via });
  };

  // A cashtag is an explicit statement of intent, so it is accepted whenever
  // the universe knows the symbol — or, if no universe is loaded, on its own.
  for (const match of text.matchAll(CASHTAG)) {
    const candidate = match[1];
    if (!candidate) continue;
    if (universe.isEmpty || universe.has(candidate)) add(candidate, 'cashtag');
  }

  if (!universe.isEmpty) {
    for (const match of text.matchAll(BARE_TICKER)) {
      const candidate = match[1];
      if (!candidate || STOPWORDS.has(candidate)) continue;
      if (universe.has(candidate)) add(candidate, 'ticker');
    }

    const normalized = normalizeCompanyName(text);
    for (const [name, symbol] of universe.names) {
      if (containsPhrase(normalized, name)) add(symbol, 'name');
    }
  }

  return { symbols: matches.map((match) => match.symbol), matches };
}

/** Word-boundary containment, so "meta" does not match "metabolism". */
function containsPhrase(haystack: string, phrase: string): boolean {
  const index = haystack.indexOf(phrase);
  if (index === -1) return false;

  const before = haystack[index - 1];
  const after = haystack[index + phrase.length];
  const isBoundary = (character: string | undefined): boolean =>
    character === undefined || !/[a-z0-9]/.test(character);

  return isBoundary(before) && isBoundary(after);
}

/** Keywords present in the text, lowercased. Empty when none match. */
export function matchKeywords(
  text: string,
  keywords: readonly string[],
): string[] {
  const haystack = text.toLowerCase();
  return keywords.filter((keyword) => haystack.includes(keyword));
}
