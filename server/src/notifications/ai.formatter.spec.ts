import {
  formatAiDigest,
  formatAiTheme,
  formatAiVerdict,
  formatWindowDigest,
  type AiVerdictInput,
} from './ai.formatter';

/**
 * Telegram rejects a whole MarkdownV2 message with a 400 when a single reserved
 * character is left unescaped, so the assertions here are mostly about escaping
 * rather than about wording.
 */
const verdict = (overrides: Partial<AiVerdictInput> = {}): AiVerdictInput => ({
  kind: 'admission',
  symbol: 'VRT',
  name: 'Vertiv Holdings Co',
  sectorSlug: 'industrials',
  stance: 'bullish',
  aiScore: 78,
  rating: 'buy',
  conviction: 0.84,
  expectedMovePercent: 4.2,
  horizonDays: 5,
  thesis: 'Won a multi-year cooling contract with a hyperscaler.',
  keyRisk: 'The order could be a reallocation rather than new capacity.',
  independentSources: 3,
  publishers: ['Reuters', 'Bloomberg', 'CNBC'],
  citations: [
    {
      headline: 'Vertiv lands hyperscaler cooling deal',
      publisher: 'Reuters',
      url: 'https://example.com/news/vertiv-deal',
      claim: 'Names the contract and its size.',
    },
  ],
  calibration: { samples: 41, directionalHitRate: 0.63 },
  minimumSamples: 20,
  ...overrides,
});

describe('ai formatter', () => {
  describe('formatAiVerdict', () => {
    it('leads with the symbol, the rating and the conviction', () => {
      // The whole point of the rewrite: a reader should get the call, its size
      // and what it rests on without scrolling.
      const message = formatAiVerdict(verdict());

      expect(message).toContain('*VRT*');
      expect(message).toContain('84%');
      expect(message).toContain('78/100');
    });

    it('escapes every reserved character in the expected move', () => {
      // `+`, `.` and `%` are all reserved; one unescaped one is a 400.
      const message = formatAiVerdict(verdict());

      expect(message).toContain('Expected \\+4\\.2% over 5d\\.');
    });

    it('omits the expected move when the model would not commit to one', () => {
      const message = formatAiVerdict(verdict({ expectedMovePercent: null }));

      expect(message).not.toContain('Expected');
    });

    it('names the number of independent sources, not the article count', () => {
      const message = formatAiVerdict(verdict());

      expect(message).toContain('3 independent sources');
      expect(message).toContain('Reuters, Bloomberg, CNBC');
    });

    it('links each citation behind its publisher', () => {
      const message = formatAiVerdict(verdict());

      expect(message).toContain(
        '[Reuters](https://example.com/news/vertiv-deal)',
      );
    });

    it('falls back to plain text for a citation with no url', () => {
      const message = formatAiVerdict(
        verdict({
          citations: [
            {
              headline: 'Vertiv lands hyperscaler cooling deal',
              publisher: 'Reuters',
              url: null,
              claim: 'Names the contract.',
            },
          ],
        }),
      );

      expect(message).toContain('Reuters');
      expect(message).not.toContain('](');
    });

    it('prints the track record once there are enough graded forecasts', () => {
      const message = formatAiVerdict(verdict());

      expect(message).toContain('63% directional');
      expect(message).toContain('n\\=41');
    });

    it('omits the track record below the sample floor', () => {
      // A hit rate over four forecasts is noise; printing it would claim an
      // accuracy the system has not measured.
      const message = formatAiVerdict(
        verdict({ calibration: { samples: 4, directionalHitRate: 0.75 } }),
      );

      expect(message).not.toContain('Track record');
    });

    it('omits it too when nothing has been graded at all', () => {
      const message = formatAiVerdict(
        verdict({ calibration: { samples: 0, directionalHitRate: null } }),
      );

      expect(message).not.toContain('Track record');
      expect(message).not.toContain('null');
    });

    it('shows the previous score on a re-rate', () => {
      const message = formatAiVerdict(
        verdict({ kind: 'rerate', previousScore: 45, aiScore: 72 }),
      );

      expect(message).toContain('45 → 72/100');
    });

    it('escapes a hyphenated company name', () => {
      const message = formatAiVerdict(verdict({ name: 'Acme-Beta Corp' }));

      expect(message).toContain('Acme\\-Beta Corp');
    });
  });

  describe('formatAiTheme', () => {
    it('reports the rate, the breadth and the symbols', () => {
      const message = formatAiTheme({
        label: 'data centre buildout',
        sectorSlug: 'technology',
        momentumZScore: 3.4,
        articleCount: 22,
        meanSentiment: 0.41,
        symbols: ['AMD', 'AVGO', 'NVDA'],
        summary: 'Coverage picked up after three separate capex raises.',
      });

      expect(message).toContain('EMERGING THEME* data centre buildout');
      expect(message).toContain('22 in 24h');
      expect(message).toContain('3\\.4σ above normal');
      expect(message).toContain('AMD, AVGO, NVDA');
    });

    it('omits the momentum line when the baseline was too thin', () => {
      const message = formatAiTheme({
        label: 'glp-1 supply',
        sectorSlug: null,
        momentumZScore: null,
        articleCount: 9,
        meanSentiment: null,
        symbols: ['LLY'],
        summary: 'Early coverage of a supply constraint.',
      });

      expect(message).not.toContain('Momentum');
      expect(message).not.toContain('Sentiment');
    });
  });

  describe('formatAiDigest', () => {
    it('includes the digest prose and the score', () => {
      const message = formatAiDigest({
        symbol: 'NVDA',
        ruleName: '5min pct move',
        direction: 'bullish',
        score: 74,
        buyRating: 'buy',
        digest: 'A 3.4% move on heavy volume. Confidence: 60%',
        precedentCount: 3,
      });

      expect(message).toContain('AI DIGEST* NVDA');
      expect(message).toContain('3\\.4% move');
      expect(message).toContain('74/100 \\(buy\\)');
      expect(message).toContain('3 similar past event\\(s\\)');
    });

    it('says there is no precedent rather than showing a zero', () => {
      // A digest written with nothing to draw on is a weaker claim, and the
      // reader should be able to see which kind they are looking at.
      const message = formatAiDigest({
        symbol: 'VRT',
        ruleName: 'AI conviction extreme',
        direction: 'bullish',
        score: null,
        buyRating: null,
        digest: 'No comparable event on record. Confidence: 25%',
        precedentCount: 0,
      });

      expect(message).toContain('none on record');
      expect(message).not.toContain('Score');
    });
  });

  describe('formatWindowDigest', () => {
    const window = {
      kind: 'hourly' as const,
      since: new Date('2026-08-14T18:00:00.000Z'),
      until: new Date('2026-08-14T19:00:00.000Z'),
      summary: 'Cooling names led after a contract award [0].',
      ranked: [
        {
          headline: 'Vertiv lands hyperscaler cooling deal',
          publisher: 'Reuters',
          url: 'https://example.com/0',
          why: 'Confirms the order and its size.',
          symbols: ['VRT'],
        },
      ],
      predictions: [
        {
          symbol: 'NVDA',
          stance: 'bullish',
          expectedMovePercent: 3.5,
          horizonDays: 5,
          conviction: 0.86,
          reasoning: 'Accelerator demand read-through.',
        },
      ],
      signalCount: 12,
      articleCount: 47,
      recommendationCount: 2,
    };

    it('leads with the window in exchange time', () => {
      const message = formatWindowDigest(window);

      expect(message).toContain('*Artemis hourly*');
      expect(message).toContain('ET');
    });

    it('links each ranked article behind its publisher', () => {
      const message = formatWindowDigest(window);

      expect(message).toContain('*What mattered*');
      expect(message).toContain('[Reuters](https://example.com/0)');
      expect(message).toContain('*VRT*');
    });

    it('prints predictions with their conviction', () => {
      const message = formatWindowDigest(window);

      expect(message).toContain('*Where this is headed*');
      expect(message).toContain('🟢 *NVDA*');
      expect(message).toContain('\\+3\\.5% over 5d');
      expect(message).toContain('86%');
    });

    it('omits the predictions block entirely when none survived the gate', () => {
      // Below the conviction bar a call is dropped, not softened into a hedge.
      const message = formatWindowDigest({ ...window, predictions: [] });

      expect(message).not.toContain('Where this is headed');
    });

    it('omits the ranked block on a window where nothing mattered', () => {
      const message = formatWindowDigest({
        ...window,
        ranked: [],
        predictions: [],
      });

      expect(message).not.toContain('What mattered');
      expect(message).toContain('Cooling names led');
    });

    it('escapes the tally line', () => {
      const message = formatWindowDigest(window);

      expect(message).toContain('12 signal\\(s\\)');
      expect(message).toContain('47 article\\(s\\)');
    });

    it('names the interval digest differently from the hourly one', () => {
      const message = formatWindowDigest({ ...window, kind: 'interval' });

      expect(message).toContain('*Artemis digest*');
    });
  });
});
