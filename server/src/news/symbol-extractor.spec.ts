import { extractSymbols, matchKeywords } from './symbol-extractor';
import { TickerUniverse, normalizeCompanyName } from './ticker-universe';

const universe = new TickerUniverse([
  { symbol: 'AAPL', name: 'Apple Inc' },
  { symbol: 'MSFT', name: 'Microsoft Corporation' },
  { symbol: 'NVDA', name: 'NVIDIA Corporation' },
  { symbol: 'PANW', name: 'Palo Alto Networks, Inc.' },
  { symbol: 'ALL', name: 'Allstate Corporation' },
  { symbol: 'IT', name: 'Gartner Inc' },
  { symbol: 'HERE', name: 'HERE GROUP LTD' },
  { symbol: 'NXGPF', name: 'NEXT PLC' },
  { symbol: 'BPOPO', name: 'POPULAR INC' },
  { symbol: 'HD', name: 'Home Depot Inc' },
]);

describe('normalizeCompanyName', () => {
  it('strips corporate suffixes and punctuation', () => {
    expect(normalizeCompanyName('Palo Alto Networks, Inc.')).toBe(
      'palo alto networks',
    );
    expect(normalizeCompanyName('Microsoft Corporation')).toBe('microsoft');
  });
});

describe('extractSymbols', () => {
  it('finds cashtags', () => {
    expect(
      extractSymbols('Big day for $AAPL and $MSFT', universe).symbols,
    ).toEqual(['AAPL', 'MSFT']);
  });

  it('finds bare tickers that the universe confirms', () => {
    expect(extractSymbols('NVDA beats estimates', universe).symbols).toEqual([
      'NVDA',
    ]);
  });

  it('ignores uppercase words that are stopwords, even when listed', () => {
    // Both ALL and IT are genuine symbols in the fixture universe.
    const result = extractSymbols('US GDP data lifts ALL of IT', universe);
    expect(result.symbols).toEqual([]);
  });

  it('ignores tickers the universe does not know', () => {
    expect(extractSymbols('ZZZZ soars 40%', universe).symbols).toEqual([]);
  });

  it('matches company names in prose', () => {
    const result = extractSymbols(
      'Palo Alto Networks announced a acquisition',
      universe,
    );
    expect(result.symbols).toContain('PANW');
    expect(result.matches[0]?.via).toBe('name');
  });

  it('does not match single-word names that are ordinary English', () => {
    // Every one of these is a real listing whose name normalises to a common
    // word: HERE GROUP, NEXT PLC, POPULAR INC.
    expect(
      extractSymbols(
        'Here are the big things to watch next week for popular stocks',
        universe,
      ).symbols,
    ).toEqual([]);
  });

  it('does not name-match OTC listings with generic names', () => {
    const withOtc = new TickerUniverse([
      { symbol: 'INSSF', name: 'SEMICONDUCTOR HOLDINGS INC', exchange: 'OOTC' },
      { symbol: 'LITE', name: 'LUMENTUM HOLDINGS INC', exchange: 'XNAS' },
    ]);
    const result = extractSymbols(
      'Lumentum earnings loom for the semiconductor sector',
      withOtc,
    );
    expect(result.symbols).toEqual(['LITE']);
  });

  it('still matches multi-word names', () => {
    expect(
      extractSymbols('Home Depot raised its dividend again', universe).symbols,
    ).toContain('HD');
  });

  it('does not match a company name inside a longer word', () => {
    expect(extractSymbols('Applesauce sales rise', universe).symbols).toEqual(
      [],
    );
  });

  it('reports each symbol once, however many ways it matched', () => {
    const result = extractSymbols(
      '$AAPL — Apple Inc rallies, AAPL leads',
      universe,
    );
    expect(result.symbols).toEqual(['AAPL']);
  });

  it('accepts cashtags but nothing else when no universe is loaded', () => {
    const empty = new TickerUniverse([]);
    const result = extractSymbols('$TSLA up while GDP and NVDA slip', empty);
    expect(result.symbols).toEqual(['TSLA']);
  });
});

describe('matchKeywords', () => {
  it('is case-insensitive and returns only what matched', () => {
    expect(
      matchKeywords('Shares SURGE after upgrade', [
        'surge',
        'upgrade',
        'beats',
      ]),
    ).toEqual(['surge', 'upgrade']);
  });

  it('returns nothing when no keyword is configured', () => {
    expect(matchKeywords('anything', [])).toEqual([]);
  });
});
