import type { UniverseEntry } from '@/news/ticker-universe';
import type { ArticleIntel } from './schemas/article-intel.schema';
import {
  isAdmissible,
  themeSlug,
  validateIntel,
  type SymbolLookup,
} from './intel.validator';

/**
 * A stand-in for the loaded ticker universe. Structural, so the validator can be
 * tested without a filesystem — the real `TickerUniverse` satisfies the same
 * shape.
 */
const lookup = (entries: readonly UniverseEntry[]): SymbolLookup => {
  const bySymbol = new Map(entries.map((entry) => [entry.symbol, entry]));
  return { get: (symbol) => bySymbol.get(symbol.toUpperCase()) };
};

const UNIVERSE = lookup([
  { symbol: 'NVDA', name: 'NVIDIA Corp', exchange: 'XNAS' },
  { symbol: 'AMD', name: 'Advanced Micro Devices', exchange: 'XNAS' },
  // An OTC shell: present in the universe file but not somewhere Artemis acts.
  { symbol: 'SHELL', name: 'Shell Holdings', exchange: 'OTCM' },
]);

const reading = (overrides: Partial<ArticleIntel> = {}): ArticleIntel => ({
  articleIndex: 0,
  catalyst: 'guidance',
  primarySymbols: [{ symbol: 'NVDA', direction: 'bullish', confidence: 0.8 }],
  peerSymbols: [],
  themes: [{ label: 'data centre buildout', strength: 0.9 }],
  sector: 'technology',
  sentiment: 0.7,
  forwardLooking: true,
  horizonDays: 90,
  novelty: 0.6,
  confidence: 0.75,
  rationale: 'Guidance raised on data-centre demand.',
  ...overrides,
});

describe('intel validator', () => {
  describe('symbol verification', () => {
    it('keeps a symbol that exists on a major exchange', () => {
      const validated = validateIntel(reading(), UNIVERSE);
      expect(validated.symbols).toEqual([
        {
          symbol: 'NVDA',
          role: 'primary',
          direction: 'bullish',
          confidence: 0.8,
          name: 'NVIDIA Corp',
          exchange: 'XNAS',
        },
      ]);
    });

    it('drops a ticker the model invented', () => {
      // The guardrail that makes direct AI admission safe: the model picks which
      // real symbol matters, it does not get to decide that one exists.
      const validated = validateIntel(
        reading({
          primarySymbols: [
            { symbol: 'ZZZZ', direction: 'bullish', confidence: 0.95 },
          ],
        }),
        UNIVERSE,
      );

      expect(validated.symbols).toEqual([]);
      expect(validated.droppedSymbols).toEqual(['ZZZZ']);
    });

    it('drops a symbol listed somewhere Artemis will not act on', () => {
      const validated = validateIntel(
        reading({
          primarySymbols: [
            { symbol: 'SHELL', direction: 'bullish', confidence: 0.9 },
          ],
        }),
        UNIVERSE,
      );

      expect(validated.symbols).toEqual([]);
      expect(validated.droppedSymbols).toEqual(['SHELL']);
    });

    it('uppercases and trims what the model returned', () => {
      const validated = validateIntel(
        reading({
          primarySymbols: [
            { symbol: ' nvda ', direction: 'bullish', confidence: 0.8 },
          ],
        }),
        UNIVERSE,
      );

      expect(validated.symbols[0]?.symbol).toBe('NVDA');
    });

    it('keeps a symbol as primary when it is also named as a peer', () => {
      const validated = validateIntel(
        reading({ peerSymbols: ['NVDA', 'AMD'] }),
        UNIVERSE,
      );

      expect(
        validated.symbols.map((entry) => [entry.symbol, entry.role]),
      ).toEqual([
        ['NVDA', 'primary'],
        ['AMD', 'peer'],
      ]);
    });

    it('gives a peer no direction of its own', () => {
      // The article said something about the primary. Inferring a direction for
      // a supplier would be inventing a claim the article did not make.
      const validated = validateIntel(
        reading({ peerSymbols: ['AMD'] }),
        UNIVERSE,
      );
      const peer = validated.symbols.find((entry) => entry.symbol === 'AMD');
      expect(peer?.direction).toBe('neutral');
    });

    it('reports each invented symbol once', () => {
      const validated = validateIntel(
        reading({
          primarySymbols: [
            { symbol: 'ZZZZ', direction: 'bullish', confidence: 0.9 },
          ],
          peerSymbols: ['ZZZZ'],
        }),
        UNIVERSE,
      );

      expect(validated.droppedSymbols).toEqual(['ZZZZ']);
    });
  });

  describe('clamping', () => {
    it('pulls an out-of-range sentiment back onto the scale', () => {
      const validated = validateIntel(reading({ sentiment: 4 }), UNIVERSE);
      expect(validated.sentiment).toBe(1);
    });

    it('treats a non-finite confidence as no confidence at all', () => {
      const validated = validateIntel(
        reading({ confidence: Number.NaN }),
        UNIVERSE,
      );
      expect(validated.confidence).toBe(0);
    });
  });

  describe('themes', () => {
    it('slugs the label and keeps the original for display', () => {
      const validated = validateIntel(reading(), UNIVERSE);
      expect(validated.themes).toEqual([
        {
          slug: 'data-centre-buildout',
          label: 'data centre buildout',
          strength: 0.9,
        },
      ]);
    });

    it('collapses two spellings of the same theme', () => {
      const validated = validateIntel(
        reading({
          themes: [
            { label: 'AI data-centre buildout', strength: 0.9 },
            { label: 'ai data centre buildout', strength: 0.4 },
          ],
        }),
        UNIVERSE,
      );

      // Counting the same idea twice would halve every momentum rate.
      expect(validated.themes).toHaveLength(1);
      expect(validated.themes[0]?.strength).toBe(0.9);
    });

    it('drops a label with nothing sluggable in it', () => {
      const validated = validateIntel(
        reading({ themes: [{ label: '---', strength: 0.9 }] }),
        UNIVERSE,
      );
      expect(validated.themes).toEqual([]);
    });
  });

  describe('isAdmissible', () => {
    const admissible = (overrides: Partial<ArticleIntel> = {}) => {
      const validated = validateIntel(reading(overrides), UNIVERSE);
      const symbol = validated.symbols[0];
      return symbol ? isAdmissible(validated, symbol, 0.6) : false;
    };

    it('admits at exactly the configured confidence', () => {
      // Inclusive on purpose: 0.60 is the user's threshold, and a reading that
      // hits it exactly should not be silently rejected.
      expect(
        admissible({
          confidence: 0.6,
          primarySymbols: [
            { symbol: 'NVDA', direction: 'bullish', confidence: 0.6 },
          ],
        }),
      ).toBe(true);
    });

    it('refuses just below the threshold', () => {
      expect(admissible({ confidence: 0.59 })).toBe(false);
    });

    it('refuses when the symbol confidence lags the article confidence', () => {
      expect(
        admissible({
          confidence: 0.9,
          primarySymbols: [
            { symbol: 'NVDA', direction: 'bullish', confidence: 0.4 },
          ],
        }),
      ).toBe(false);
    });

    it('refuses a bearish reading', () => {
      // There is nothing to act on in a bearish view of a stock Artemis does not
      // hold and does not track.
      expect(
        admissible({
          primarySymbols: [
            { symbol: 'NVDA', direction: 'bearish', confidence: 0.9 },
          ],
        }),
      ).toBe(false);
    });

    it('refuses an article that only reports what already happened', () => {
      expect(admissible({ forwardLooking: false })).toBe(false);
    });

    it('refuses a peer, however confident the article was', () => {
      const validated = validateIntel(
        reading({ primarySymbols: [], peerSymbols: ['AMD'], confidence: 0.99 }),
        UNIVERSE,
      );
      const peer = validated.symbols[0];
      expect(peer && isAdmissible(validated, peer, 0.6)).toBe(false);
    });
  });

  describe('themeSlug', () => {
    it('caps at the column width', () => {
      expect(themeSlug('a'.repeat(200))).toHaveLength(64);
    });

    it('leaves no leading or trailing separator', () => {
      expect(themeSlug('  GLP-1 supply!  ')).toBe('glp-1-supply');
    });
  });
});
