import {
  formatAiAdmission,
  formatAiDigest,
  formatAiRerate,
  formatAiTheme,
  type AiAdmissionInput,
} from './ai.formatter';

/**
 * Telegram rejects a whole MarkdownV2 message with a 400 when a single reserved
 * character is left unescaped, so the assertions here are mostly about escaping
 * rather than about wording.
 */
const admission = (
  overrides: Partial<AiAdmissionInput> = {},
): AiAdmissionInput => ({
  symbol: 'VRT',
  name: 'Vertiv Holdings Co',
  sectorSlug: 'industrials',
  catalyst: 'contract',
  confidence: 0.82,
  aiScore: 78,
  aiRating: 'buy',
  rationale: 'Won a multi-year cooling contract with a hyperscaler.',
  themes: ['data centre buildout'],
  headline: 'Vertiv lands hyperscaler cooling deal',
  url: 'https://example.com/news/vertiv-deal',
  publisher: 'Reuters',
  ...overrides,
});

describe('ai formatter', () => {
  describe('formatAiAdmission', () => {
    it('leads with the symbol and says the AI is now tracking it', () => {
      // The system started following a stock on its own, so the message has to
      // say that plainly rather than looking like an ordinary alert.
      expect(formatAiAdmission(admission())).toContain('AI TRACKING* VRT');
    });

    it('shows the confidence as a percentage', () => {
      expect(formatAiAdmission(admission())).toContain('82%');
    });

    it('carries the catalyst, sector, theme and rationale', () => {
      const message = formatAiAdmission(admission());
      expect(message).toContain('contract');
      expect(message).toContain('industrials');
      expect(message).toContain('data centre buildout');
      expect(message).toContain('cooling contract');
    });

    it('links the article it read', () => {
      expect(formatAiAdmission(admission())).toContain(
        '](https://example.com/news/vertiv-deal)',
      );
    });

    it('still renders the headline when there is no link', () => {
      const message = formatAiAdmission(admission({ url: null }));
      expect(message).toContain('Vertiv lands hyperscaler cooling deal');
      expect(message).not.toContain('](');
    });

    it('escapes reserved characters in the rationale', () => {
      const message = formatAiAdmission(
        admission({ rationale: 'Revenue up 12.5% (guidance raised).' }),
      );
      expect(message).toContain('12\\.5%');
      expect(message).toContain('\\(guidance raised\\)');
    });

    it('escapes a hyphenated company name', () => {
      const message = formatAiAdmission(admission({ name: 'Acme-Beta Corp' }));
      expect(message).toContain('Acme\\-Beta Corp');
    });

    it('omits the sector line when the symbol is unclassified', () => {
      expect(formatAiAdmission(admission({ sectorSlug: null }))).not.toContain(
        'Sector',
      );
    });

    it('renders the underlying score even at the admission floor', () => {
      expect(
        formatAiAdmission(admission({ confidence: 0.6, aiScore: 60 })),
      ).toContain('60/100');
    });
  });

  describe('formatAiRerate', () => {
    it('shows the move from the old rating to the new one', () => {
      const message = formatAiRerate({
        symbol: 'NVDA',
        previousScore: 78,
        previousRating: 'buy',
        aiScore: 45,
        aiRating: 'sell',
        confidence: 0.7,
        deterministicScore: 41,
        thesis: 'Guidance cut removes the data-centre premium.',
        trigger: 'a material catalyst was reported',
      });

      expect(message).toContain('AI RATING UPDATE* NVDA');
      expect(message).toContain('78/100 \\(buy\\) → 45/100');
      expect(message).toContain('41/100');
    });

    it('reads sensibly for a first rating with no previous score', () => {
      const message = formatAiRerate({
        symbol: 'AMD',
        previousScore: null,
        previousRating: null,
        aiScore: 72,
        aiRating: 'buy',
        confidence: 0.6,
        deterministicScore: null,
        thesis: 'Accelerator share gains.',
        trigger: 'rule score diverged from the AI rating',
      });

      expect(message).toContain('n/a');
      expect(message).not.toContain('undefined');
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
});
