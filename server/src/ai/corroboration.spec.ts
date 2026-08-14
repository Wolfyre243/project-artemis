import {
  computeCorroboration,
  dedupeByFingerprint,
  type CorroborationRow,
} from './corroboration';

const NOW = Date.parse('2026-08-14T15:00:00.000Z');
const HOUR = 60 * 60 * 1_000;

const row = (overrides: Partial<CorroborationRow> = {}): CorroborationRow => ({
  newsId: 'news-1',
  headline: 'Vertiv lands hyperscaler cooling deal',
  summary: null,
  url: 'https://example.com/1',
  publisherSlug: 'reuters',
  publisherName: 'Reuters',
  fingerprint: 'fp-deal',
  publishedAt: NOW - HOUR,
  role: 'primary',
  direction: 'bullish',
  symbolConfidence: 0.8,
  catalyst: 'contract',
  sentiment: 0.6,
  ...overrides,
});

describe('computeCorroboration', () => {
  it('counts four wires carrying one story as one source', () => {
    // The whole reason the function exists. Four `news` rows, four mentions,
    // four readings — but one piece of evidence.
    const wires = ['Reuters', 'AP', 'Barchart', 'Zacks'].map((publisher, i) =>
      row({
        newsId: `news-${i}`,
        publisherName: publisher,
        publishedAt: NOW - HOUR - i * 60_000,
      }),
    );

    const result = computeCorroboration(wires, { now: NOW, stance: 'bullish' });

    expect(result.independentSources).toBe(1);
    expect(result.agreeing).toBe(1);
    expect(result.articles).toHaveLength(1);
    expect(result.articles[0]?.copies).toBe(4);
    // The publisher list is still four, because that is what a reader sees.
    expect(result.distinctPublishers).toBe(4);
  });

  it('counts genuinely separate stories separately', () => {
    const result = computeCorroboration(
      [
        row({ newsId: 'a', fingerprint: 'fp-a' }),
        row({ newsId: 'b', fingerprint: 'fp-b', publisherName: 'Bloomberg' }),
        row({ newsId: 'c', fingerprint: 'fp-c', publisherName: 'CNBC' }),
      ],
      { now: NOW, stance: 'bullish' },
    );

    expect(result.independentSources).toBe(3);
    expect(result.agreeing).toBe(3);
    expect(result.agreementRatio).toBe(1);
  });

  it('treats a null fingerprint as its own story', () => {
    // Rows written before the column existed must not all collapse into one
    // cluster, which would understate corroboration to zero.
    const result = computeCorroboration(
      [
        row({ newsId: 'a', fingerprint: null }),
        row({ newsId: 'b', fingerprint: null }),
      ],
      { now: NOW, stance: 'bullish' },
    );

    expect(result.independentSources).toBe(2);
  });

  it('counts opposing readings as contradiction', () => {
    const result = computeCorroboration(
      [
        row({ newsId: 'a', fingerprint: 'fp-a' }),
        row({ newsId: 'b', fingerprint: 'fp-b', direction: 'bearish' }),
        row({ newsId: 'c', fingerprint: 'fp-c', direction: 'bearish' }),
      ],
      { now: NOW, stance: 'bullish' },
    );

    expect(result.agreeing).toBe(1);
    expect(result.contradicting).toBe(2);
    expect(result.agreementRatio).toBeCloseTo(1 / 3);
  });

  it('excludes neutral readings from the ratio rather than counting them against', () => {
    const result = computeCorroboration(
      [
        row({ newsId: 'a', fingerprint: 'fp-a' }),
        row({ newsId: 'b', fingerprint: 'fp-b', direction: 'neutral' }),
      ],
      { now: NOW, stance: 'bullish' },
    );

    expect(result.agreeing).toBe(1);
    expect(result.contradicting).toBe(0);
    expect(result.agreementRatio).toBe(1);
    expect(result.independentSources).toBe(2);
  });

  it('gives a cluster the vote of its most confident reading', () => {
    const result = computeCorroboration(
      [
        row({ newsId: 'a', direction: 'bearish', symbolConfidence: 0.3 }),
        row({ newsId: 'b', direction: 'bullish', symbolConfidence: 0.9 }),
      ],
      { now: NOW, stance: 'bullish' },
    );

    expect(result.agreeing).toBe(1);
    expect(result.contradicting).toBe(0);
  });

  it('ignores peer mentions entirely', () => {
    // A read-through mention of a supplier is the same opinion once removed,
    // not a second source's opinion.
    const result = computeCorroboration(
      [
        row({ newsId: 'a', fingerprint: 'fp-a' }),
        row({ newsId: 'b', fingerprint: 'fp-b', role: 'peer' }),
      ],
      { now: NOW, stance: 'bullish' },
    );

    expect(result.independentSources).toBe(1);
  });

  it('reports the age of the freshest story, not the oldest', () => {
    const result = computeCorroboration(
      [
        row({ newsId: 'a', fingerprint: 'fp-a', publishedAt: NOW - 12 * HOUR }),
        row({ newsId: 'b', fingerprint: 'fp-b', publishedAt: NOW - 2 * HOUR }),
      ],
      { now: NOW, stance: 'bullish' },
    );

    expect(result.freshestAgeHours).toBeCloseTo(2);
    expect(result.articles[0]?.newsId).toBe('b');
  });

  it('has no opinion on an empty input', () => {
    const result = computeCorroboration([], { now: NOW, stance: 'bullish' });

    expect(result.independentSources).toBe(0);
    expect(result.agreementRatio).toBeNull();
    expect(result.freshestAgeHours).toBeNull();
    expect(result.articles).toEqual([]);
  });

  it('collects the distinct catalysts behind the case', () => {
    const result = computeCorroboration(
      [
        row({ newsId: 'a', fingerprint: 'fp-a', catalyst: 'contract' }),
        row({ newsId: 'b', fingerprint: 'fp-b', catalyst: 'earnings' }),
        row({ newsId: 'c', fingerprint: 'fp-c', catalyst: 'earnings' }),
      ],
      { now: NOW, stance: 'bullish' },
    );

    expect(result.catalystKinds.sort()).toEqual(['contract', 'earnings']);
  });
});

describe('dedupeByFingerprint', () => {
  it('keeps the earliest copy of a syndicated story', () => {
    const result = dedupeByFingerprint([
      { newsId: 'late', fingerprint: 'fp', publishedAt: NOW },
      { newsId: 'first', fingerprint: 'fp', publishedAt: NOW - HOUR },
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]?.newsId).toBe('first');
  });

  it('returns newest first', () => {
    const result = dedupeByFingerprint([
      { newsId: 'old', fingerprint: 'a', publishedAt: NOW - HOUR },
      { newsId: 'new', fingerprint: 'b', publishedAt: NOW },
    ]);

    expect(result.map((row) => row.newsId)).toEqual(['new', 'old']);
  });

  it('keeps null-fingerprint rows apart', () => {
    const result = dedupeByFingerprint([
      { newsId: 'a', fingerprint: null, publishedAt: NOW },
      { newsId: 'b', fingerprint: null, publishedAt: NOW - 1 },
    ]);

    expect(result).toHaveLength(2);
  });
});
