import type { UniverseEntry } from '@/news/ticker-universe';
import type { SymbolLookup } from './intel.validator';
import type { Verdict, WindowDigest } from './schemas/verdict.schema';
import {
  validateVerdict,
  validateWindowDigest,
  type EvidenceArticle,
} from './verdict.validator';

const EVIDENCE: EvidenceArticle[] = [
  {
    newsId: 'news-0',
    headline: 'Vertiv lands hyperscaler cooling deal',
    publisher: 'Reuters',
    url: 'https://example.com/0',
  },
  {
    newsId: 'news-1',
    headline: 'Analysts raise Vertiv targets',
    publisher: 'Bloomberg',
    url: 'https://example.com/1',
  },
];

const ENTRIES: Record<string, UniverseEntry> = {
  NVDA: { symbol: 'NVDA', name: 'NVIDIA Corp', exchange: 'XNAS' },
  SHELL: { symbol: 'SHELL', name: 'Shell Holdings', exchange: 'OTCM' },
};

const lookup: SymbolLookup = {
  get: (symbol) => ENTRIES[symbol],
};

const verdict = (overrides: Partial<Verdict> = {}): Verdict => ({
  stance: 'bullish',
  aiScore: 78,
  rating: 'buy',
  confidence: 0.8,
  expectedMovePercent: 4.2,
  horizonDays: 5,
  supporting: [
    { articleIndex: 0, stance: 'bullish', claim: 'Names the contract.' },
    { articleIndex: 1, stance: 'bullish', claim: 'Targets raised.' },
  ],
  contradicting: [],
  keyRisk: 'The order may be a reallocation.',
  thesis: 'Cooling demand is being pulled forward.',
  ...overrides,
});

describe('validateVerdict', () => {
  it('resolves citations to the articles the model was shown', () => {
    const result = validateVerdict(verdict(), EVIDENCE);

    expect(result.supporting).toHaveLength(2);
    expect(result.supporting[0]?.newsId).toBe('news-0');
    expect(result.supporting[0]?.publisher).toBe('Reuters');
    expect(result.droppedCitations).toEqual([]);
  });

  it('drops a citation pointing outside the evidence block', () => {
    // The same containment that stops a hallucinated ticker being admitted,
    // applied to a hallucinated source.
    const result = validateVerdict(
      verdict({
        supporting: [
          { articleIndex: 0, stance: 'bullish', claim: 'Real.' },
          { articleIndex: 9, stance: 'bullish', claim: 'Invented.' },
        ],
      }),
      EVIDENCE,
    );

    expect(result.supporting).toHaveLength(1);
    expect(result.droppedCitations).toEqual([9]);
  });

  it('counts one article once however many times it is cited', () => {
    const result = validateVerdict(
      verdict({
        supporting: [
          { articleIndex: 0, stance: 'bullish', claim: 'First point.' },
          { articleIndex: 0, stance: 'bullish', claim: 'Same article again.' },
        ],
      }),
      EVIDENCE,
    );

    expect(result.supporting).toHaveLength(1);
  });

  it('nulls the expected move on a neutral stance', () => {
    // "Neutral, and it will move 4%" is not a claim that can be graded.
    const result = validateVerdict(
      verdict({ stance: 'neutral', expectedMovePercent: 4.2 }),
      EVIDENCE,
    );

    expect(result.expectedMovePercent).toBeNull();
  });

  it('clamps an out-of-range score', () => {
    const result = validateVerdict(verdict({ aiScore: 140 }), EVIDENCE);

    expect(result.aiScore).toBe(100);
  });

  it('treats a non-finite confidence as zero', () => {
    const result = validateVerdict(
      verdict({ confidence: Number.NaN }),
      EVIDENCE,
    );

    expect(result.confidence).toBe(0);
  });

  it('keeps contradicting citations, which are the point of asking for them', () => {
    const result = validateVerdict(
      verdict({
        contradicting: [
          { articleIndex: 1, stance: 'bearish', claim: 'Margin pressure.' },
        ],
      }),
      EVIDENCE,
    );

    expect(result.contradicting).toHaveLength(1);
    expect(result.contradicting[0]?.newsId).toBe('news-1');
  });
});

const digest = (overrides: Partial<WindowDigest> = {}): WindowDigest => ({
  summary: 'Cooling names led on a contract award [0].',
  ranked: [
    {
      articleIndex: 0,
      importance: 0.9,
      why: 'Confirms the order.',
      symbols: ['VRT'],
    },
  ],
  predictions: [
    {
      symbol: 'NVDA',
      stance: 'bullish',
      expectedMovePercent: 3.5,
      horizonDays: 5,
      confidence: 0.8,
      articleIndexes: [0, 1],
      reasoning: 'Accelerator demand read-through.',
    },
  ],
  ...overrides,
});

describe('validateWindowDigest', () => {
  const options = { maxRanked: 5, withPredictions: true };

  it('resolves ranked articles back to real rows', () => {
    const result = validateWindowDigest(digest(), EVIDENCE, lookup, options);

    expect(result.ranked).toHaveLength(1);
    expect(result.ranked[0]?.url).toBe('https://example.com/0');
  });

  it('drops a ranked article that does not exist', () => {
    const result = validateWindowDigest(
      digest({
        ranked: [
          { articleIndex: 7, importance: 1, why: 'Invented.', symbols: [] },
        ],
      }),
      EVIDENCE,
      lookup,
      options,
    );

    expect(result.ranked).toEqual([]);
    expect(result.droppedCitations).toEqual([7]);
  });

  it('collapses duplicate rankings onto the highest importance', () => {
    const result = validateWindowDigest(
      digest({
        ranked: [
          { articleIndex: 0, importance: 0.2, why: 'Low.', symbols: [] },
          { articleIndex: 0, importance: 0.9, why: 'High.', symbols: [] },
        ],
      }),
      EVIDENCE,
      lookup,
      options,
    );

    expect(result.ranked).toHaveLength(1);
    expect(result.ranked[0]?.why).toBe('High.');
  });

  it('sorts by importance and truncates to the cap', () => {
    const result = validateWindowDigest(
      digest({
        ranked: [
          { articleIndex: 0, importance: 0.3, why: 'Second.', symbols: [] },
          { articleIndex: 1, importance: 0.8, why: 'First.', symbols: [] },
        ],
      }),
      EVIDENCE,
      lookup,
      { maxRanked: 1, withPredictions: true },
    );

    expect(result.ranked).toHaveLength(1);
    expect(result.ranked[0]?.why).toBe('First.');
  });

  it('drops a prediction on a symbol that does not exist', () => {
    const result = validateWindowDigest(
      digest({
        predictions: [
          {
            symbol: 'ZZZZ',
            stance: 'bullish',
            expectedMovePercent: 2,
            horizonDays: 1,
            confidence: 0.9,
            articleIndexes: [0],
            reasoning: 'Invented.',
          },
        ],
      }),
      EVIDENCE,
      lookup,
      options,
    );

    expect(result.predictions).toEqual([]);
    expect(result.droppedSymbols).toEqual(['ZZZZ']);
  });

  it('drops a prediction on an OTC listing', () => {
    // Same major-listing rule the admission path applies.
    const result = validateWindowDigest(
      digest({
        predictions: [
          {
            symbol: 'SHELL',
            stance: 'bullish',
            expectedMovePercent: 2,
            horizonDays: 1,
            confidence: 0.9,
            articleIndexes: [0],
            reasoning: 'Thinly listed.',
          },
        ],
      }),
      EVIDENCE,
      lookup,
      options,
    );

    expect(result.predictions).toEqual([]);
  });

  it('keeps only the prediction citations that resolve', () => {
    const result = validateWindowDigest(
      digest({
        predictions: [
          {
            symbol: 'NVDA',
            stance: 'bullish',
            expectedMovePercent: 2,
            horizonDays: 1,
            confidence: 0.9,
            articleIndexes: [0, 6],
            reasoning: 'One real, one not.',
          },
        ],
      }),
      EVIDENCE,
      lookup,
      options,
    );

    expect(result.predictions[0]?.articles).toHaveLength(1);
    expect(result.droppedCitations).toEqual([6]);
  });

  it('discards predictions entirely on the interval digest', () => {
    // The interval prompt asks for an empty array; a model that volunteers
    // calls anyway must not have them printed.
    const result = validateWindowDigest(digest(), EVIDENCE, lookup, {
      maxRanked: 5,
      withPredictions: false,
    });

    expect(result.predictions).toEqual([]);
  });

  it('nulls the expected move on a neutral prediction', () => {
    const result = validateWindowDigest(
      digest({
        predictions: [
          {
            symbol: 'NVDA',
            stance: 'neutral',
            expectedMovePercent: 3,
            horizonDays: 5,
            confidence: 0.7,
            articleIndexes: [0],
            reasoning: 'No clear direction.',
          },
        ],
      }),
      EVIDENCE,
      lookup,
      options,
    );

    expect(result.predictions[0]?.expectedMovePercent).toBeNull();
  });
});
