import {
  formatFiveMinuteDigest,
  formatHourlyDigest,
  type DigestHeadline,
  type PriceMove,
} from './digest.formatter';

const headline = (overrides: Partial<DigestHeadline> = {}): DigestHeadline => ({
  headline: 'Nvidia beats estimates again',
  url: 'https://example.com/story?id=1',
  publisher: 'Reuters',
  publishedAt: new Date('2026-08-10T13:40:00.000Z'),
  symbols: ['NVDA'],
  ...overrides,
});

const move = (overrides: Partial<PriceMove> = {}): PriceMove => ({
  symbol: 'AAPL',
  open: 300,
  close: 309,
  high: 310.5,
  low: 299.25,
  percentChange: 3,
  volume: 1_250_000,
  ...overrides,
});

const aSignal = {
  symbol: 'AAPL',
  ruleName: '5min pct move',
  direction: 'bullish' as const,
};

describe('formatFiveMinuteDigest', () => {
  it('returns null when nothing happened', () => {
    expect(
      formatFiveMinuteDigest({
        signals: [],
        recommendations: [],
        headlines: [],
        articleCount: 0,
      }),
    ).toBeNull();
  });

  it('lists signals with a direction marker', () => {
    const message = formatFiveMinuteDigest({
      signals: [
        { symbol: 'AAPL', ruleName: '5min pct move', direction: 'bullish' },
        { symbol: 'MSFT', ruleName: 'Volume spike', direction: 'neutral' },
      ],
      recommendations: [],
      headlines: [],
      articleCount: 0,
    });

    expect(message).toContain('🟢 *AAPL* — 5min pct move');
    expect(message).toContain('⚪ *MSFT* — Volume spike');
    expect(message).toContain('*Signals \\(2\\)*');
  });

  it('renders headlines with the publisher as the link', () => {
    const message = formatFiveMinuteDigest({
      signals: [aSignal],
      recommendations: [],
      headlines: [headline()],
      articleCount: 12,
    });

    expect(message).toContain('*NVDA* — Nvidia beats estimates again');
    expect(message).toContain('[Reuters](https://example.com/story?id=1)');
    expect(message).toContain('12 article');
  });

  it('escapes the headline text but not the link target', () => {
    const message = formatFiveMinuteDigest({
      signals: [aSignal],
      recommendations: [],
      headlines: [
        headline({
          headline: 'Shares up 3.5% (record)',
          url: 'https://example.com/a-b_c.d',
        }),
      ],
      articleCount: 1,
    });

    expect(message).toContain('Shares up 3\\.5% \\(record\\)');
    expect(message).toContain('(https://example.com/a-b_c.d)');
  });

  it('falls back to a plain publisher when the article has no url', () => {
    const message = formatFiveMinuteDigest({
      signals: [aSignal],
      recommendations: [],
      headlines: [headline({ url: null })],
      articleCount: 1,
    });

    expect(message).toContain('_Reuters_');
    expect(message).not.toContain('](');
  });

  it('omits the ticker tag for unresolved market news', () => {
    const message = formatFiveMinuteDigest({
      signals: [aSignal],
      recommendations: [],
      headlines: [headline({ symbols: [], headline: 'Stocks drift higher' })],
      articleCount: 1,
    });

    expect(message).toContain('• Stocks drift higher');
  });

  it('truncates a long headline at a word boundary', () => {
    const long = `Regulators approve the ${'very '.repeat(40)}long deal`;
    const message = formatFiveMinuteDigest({
      signals: [aSignal],
      recommendations: [],
      headlines: [headline({ headline: long })],
      articleCount: 1,
    });

    expect(message).toContain('…');
    expect(message).not.toContain('long deal');
  });

  it('still reports the count when articles arrived but no headline was picked', () => {
    const message = formatFiveMinuteDigest({
      signals: [aSignal],
      recommendations: [],
      headlines: [],
      articleCount: 4,
    });

    expect(message).toContain('*Articles ingested:* 4');
  });

  it('stays silent for a window that only ingested articles', () => {
    // The feed always has articles in it. Firing on that alone meant a digest
    // every interval regardless of whether anything happened, which is what
    // teaches a reader to stop opening them.
    expect(
      formatFiveMinuteDigest({
        signals: [],
        recommendations: [],
        headlines: [headline()],
        articleCount: 40,
      }),
    ).toBeNull();
  });
});

describe('formatHourlyDigest', () => {
  const base = {
    moves: [move()],
    headlines: [headline()],
    maxMoves: 5,
    signalCount: 3,
    recommendations: [],
    articleCount: 20,
  };

  it('returns null on a completely quiet hour', () => {
    expect(
      formatHourlyDigest({
        moves: [],
        headlines: [],
        maxMoves: 5,
        signalCount: 0,
        recommendations: [],
        articleCount: 0,
      }),
    ).toBeNull();
  });

  it('shows open, close, range and volume per symbol', () => {
    const message = formatHourlyDigest(base) as string;

    expect(message).toContain('🟢 *AAPL* \\+3\\.00%');
    expect(message).toContain('300\\.00 → 309\\.00');
    expect(message).toContain('H 310\\.50 / L 299\\.25');
    expect(message).toContain('vol 1\\.3M'); // 1,250,000 rounds to one decimal
  });

  it('marks a fall in red and a flat hour in white', () => {
    const down = formatHourlyDigest({
      ...base,
      moves: [move({ percentChange: -1.4 })],
    }) as string;
    expect(down).toContain('🔴 *AAPL* \\-1\\.40%');

    const flat = formatHourlyDigest({
      ...base,
      moves: [move({ percentChange: 0.01 })],
    }) as string;
    expect(flat).toContain('⚪ *AAPL*');
  });

  it('handles a symbol with no computable change', () => {
    const message = formatHourlyDigest({
      ...base,
      moves: [move({ percentChange: null })],
    }) as string;
    expect(message).toContain('n/a');
  });

  it('includes headlines with their source link', () => {
    const message = formatHourlyDigest(base) as string;
    expect(message).toContain('*Notable headlines*');
    expect(message).toContain('[Reuters](https://example.com/story?id=1)');
  });

  it('summarises counts and names buy candidates', () => {
    const message = formatHourlyDigest({
      ...base,
      recommendations: [
        {
          symbol: 'NDAQ',
          mentionCount: 8,
          kind: 'news_mention',
          percentChange: null,
        },
      ],
    }) as string;

    expect(message).toContain('3 signal\\(s\\)');
    expect(message).toContain('20 article\\(s\\)');
    expect(message).toContain('1 buy candidate\\(s\\): NDAQ');
  });

  it('caps the movers list and says how many were dropped', () => {
    // One line per symbol that happened to have a bar made this the longest
    // message the system sent, most of it noise.
    const moves = ['AAPL', 'MSFT', 'NVDA', 'AMD', 'AVGO', 'INTC', 'MU'].map(
      (symbol, index) => move({ symbol, percentChange: 10 - index }),
    );
    const message = formatHourlyDigest({
      ...base,
      moves,
      maxMoves: 5,
    }) as string;

    expect(message).toContain('*AAPL*');
    expect(message).not.toContain('*MU*');
    expect(message).toContain('_\\+2 more_');
  });

  it('omits the tail line when nothing was dropped', () => {
    const message = formatHourlyDigest({ ...base, maxMoves: 5 }) as string;

    expect(message).not.toContain('more_');
  });

  it('sends even when no rule fired, as long as price moved', () => {
    const message = formatHourlyDigest({
      moves: [move()],
      headlines: [],
      maxMoves: 5,
      signalCount: 0,
      recommendations: [],
      articleCount: 0,
    });
    expect(message).toContain('*Price movement — last hour*');
  });
});
