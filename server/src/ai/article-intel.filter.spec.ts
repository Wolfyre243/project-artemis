import {
  chunk,
  estimateTokens,
  hasCatalystPhrase,
  headlineFingerprint,
  normalizeHeadline,
  readingRejection,
  type ReadingCandidate,
} from './article-intel.filter';

/**
 * The gate runs before any token is spent, so every case here is a case about
 * money: a `true` means one more article gets paid for.
 */
const article = (
  overrides: Partial<ReadingCandidate> = {},
): ReadingCandidate => ({
  headline: 'Acme Semiconductor raises full-year revenue guidance',
  summary: null,
  symbolCount: 1,
  ...overrides,
});

describe('article-intel filter', () => {
  describe('readingRejection', () => {
    it('reads an article that names a symbol', () => {
      expect(readingRejection(article())).toBeUndefined();
    });

    it('rejects a headline too short to contain anything', () => {
      expect(readingRejection(article({ headline: 'Markets update' }))).toBe(
        'too_short',
      );
    });

    it('rejects an article naming no symbol and describing no event', () => {
      expect(
        readingRejection(
          article({
            headline: 'Three things to watch in the market this afternoon',
            symbolCount: 0,
          }),
        ),
      ).toBe('nothing_to_read');
    });

    it('reads an article with no symbol when it describes a catalyst', () => {
      // The whole point of the AI pass: this names no ticker, so the
      // deterministic extractor discards it, but a contract win is exactly the
      // kind of thing worth reading closely.
      expect(
        readingRejection(
          article({
            headline:
              'Contract manufacturer wins $2bn order from unnamed hyperscaler',
            symbolCount: 0,
          }),
        ),
      ).toBeUndefined();
    });

    it('finds the catalyst in the summary as well as the headline', () => {
      expect(
        readingRejection(
          article({
            headline: 'A quiet session for the industrials complex',
            summary: 'The regulator granted approval late on Tuesday.',
            symbolCount: 0,
          }),
        ),
      ).toBeUndefined();
    });

    it('rejects a headline already seen inside the window', () => {
      const candidate = article();
      const seen = new Set([headlineFingerprint(candidate.headline)]);
      expect(readingRejection(candidate, seen)).toBe('duplicate_headline');
    });
  });

  describe('headlineFingerprint', () => {
    it('collapses wire rewrites of one story onto one fingerprint', () => {
      // These four are what the general-news feeds are actually full of, and
      // reading each of them separately is the single largest waste available.
      const variants = [
        'Acme Corp raises full-year guidance',
        'UPDATE 2- Acme Corp raises full-year guidance',
        'EXCLUSIVE: Acme Corp raises full-year guidance',
        'Reuters - Acme Corp raises full-year guidance!',
      ];

      const fingerprints = new Set(variants.map(headlineFingerprint));
      expect(fingerprints.size).toBe(1);
    });

    it('keeps genuinely different stories apart', () => {
      expect(headlineFingerprint('Acme raises guidance')).not.toBe(
        headlineFingerprint('Acme cuts guidance'),
      );
    });
  });

  describe('normalizeHeadline', () => {
    it('strips punctuation, casing and repeated whitespace', () => {
      expect(normalizeHeadline('  Acme,   Inc. BEATS!  ')).toBe(
        'acme inc beats',
      );
    });

    it('leaves a headline with no prefix untouched apart from casing', () => {
      expect(normalizeHeadline('Acme wins contract')).toBe(
        'acme wins contract',
      );
    });
  });

  describe('hasCatalystPhrase', () => {
    it('matches regardless of case', () => {
      expect(hasCatalystPhrase('FDA APPROVAL GRANTED')).toBe(true);
    });

    it('does not match ordinary market commentary', () => {
      expect(hasCatalystPhrase('Stocks drifted sideways into the close')).toBe(
        false,
      );
    });
  });

  describe('chunk', () => {
    it('splits into full batches plus a remainder', () => {
      expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    });

    it('returns nothing for an empty list', () => {
      expect(chunk([], 12)).toEqual([]);
    });

    it('refuses a non-positive size rather than looping forever', () => {
      expect(() => chunk([1, 2], 0)).toThrow('chunk size must be positive');
    });
  });

  describe('estimateTokens', () => {
    it('errs high, which is the safe direction for a budget guard', () => {
      // 12 characters of terse ticker-dense text is more like two tokens than
      // three, and over-reserving is corrected by `settle` afterwards.
      expect(estimateTokens('AAPL beats!!')).toBe(3);
    });

    it('is zero for empty text', () => {
      expect(estimateTokens('')).toBe(0);
    });
  });
});
