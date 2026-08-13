import {
  computeThemeMomentum,
  DEFAULT_MOMENTUM_OPTIONS,
  isEmerging,
  type ThemeMention,
} from './theme-momentum';

const HOUR_MS = 60 * 60 * 1_000;
/** Fixed so the hourly bucketing is what is under test, not the clock. */
const NOW = new Date('2026-08-13T12:00:00Z').getTime();

const options = { now: NOW, ...DEFAULT_MOMENTUM_OPTIONS };

/** A mention `hoursAgo` before `NOW`. */
const mention = (
  hoursAgo: number,
  overrides: Partial<ThemeMention> = {},
): ThemeMention => ({
  themeSlug: 'data-centre-buildout',
  readAt: NOW - hoursAgo * HOUR_MS,
  symbol: 'NVDA',
  sentiment: 0.5,
  ...overrides,
});

/** Hourly buckets in the baseline range, i.e. everything before `recentHours`. */
const BASELINE_BUCKETS =
  DEFAULT_MOMENTUM_OPTIONS.baselineHours - DEFAULT_MOMENTUM_OPTIONS.recentHours;

/**
 * Exactly one mention in every baseline bucket — a steady drumbeat with no
 * spike, and a perfectly flat sample.
 *
 * The `+ 1` matters: a mention exactly `recentHours` old falls in the *recent*
 * window, not the baseline, so the buckets run from `recentHours + 1` to
 * `baselineHours` inclusive.
 */
const steadyBaseline = (): ThemeMention[] =>
  Array.from({ length: BASELINE_BUCKETS }, (_, index) =>
    mention(DEFAULT_MOMENTUM_OPTIONS.recentHours + 1 + index),
  );

describe('theme momentum', () => {
  describe('counting', () => {
    it('counts only the recent window as the measured rate', () => {
      const [momentum] = computeThemeMomentum(
        [mention(1), mention(2), mention(40)],
        options,
      );
      expect(momentum?.articleCount).toBe(2);
    });

    it('counts distinct symbols, not articles', () => {
      const [momentum] = computeThemeMomentum(
        [
          mention(1, { symbol: 'NVDA' }),
          mention(2, { symbol: 'NVDA' }),
          mention(3, { symbol: 'AMD' }),
        ],
        options,
      );

      expect(momentum?.articleCount).toBe(3);
      expect(momentum?.distinctSymbols).toBe(2);
      expect(momentum?.symbols).toEqual(['AMD', 'NVDA']);
    });

    it('ignores mentions with no tradable symbol when counting breadth', () => {
      const [momentum] = computeThemeMomentum(
        [mention(1, { symbol: null }), mention(2, { symbol: 'NVDA' })],
        options,
      );

      // The article still counts toward the coverage rate — a story with no
      // ticker in it is still coverage — but it is not a symbol.
      expect(momentum?.articleCount).toBe(2);
      expect(momentum?.distinctSymbols).toBe(1);
    });

    it('averages sentiment over the recent window only', () => {
      const [momentum] = computeThemeMomentum(
        [
          mention(1, { sentiment: 1 }),
          mention(2, { sentiment: 0 }),
          mention(40, { sentiment: -1 }),
        ],
        options,
      );
      expect(momentum?.meanSentiment).toBe(0.5);
    });

    it('separates themes', () => {
      const momentum = computeThemeMomentum(
        [mention(1), mention(1, { themeSlug: 'glp-1-supply' })],
        options,
      );
      expect(momentum.map((entry) => entry.themeSlug).sort()).toEqual([
        'data-centre-buildout',
        'glp-1-supply',
      ]);
    });
  });

  describe('the null contract', () => {
    it('returns null momentum for a theme with no history', () => {
      // A brand-new theme is unknown, not normal. Reporting zero would let the
      // first article about anything read as an average day.
      const [momentum] = computeThemeMomentum([mention(1)], options);
      expect(momentum?.momentumZScore).toBeNull();
      expect(momentum?.sampleSize).toBe(0);
    });

    it('returns null when the baseline has too few buckets to trust', () => {
      const shallow = Array.from({ length: 5 }, (_, index) =>
        mention(DEFAULT_MOMENTUM_OPTIONS.recentHours + 1 + index),
      );

      const [momentum] = computeThemeMomentum(shallow, {
        ...options,
        // A baseline barely longer than the recent window cannot support a
        // standard deviation that means anything.
        baselineHours: DEFAULT_MOMENTUM_OPTIONS.recentHours + 5,
      });

      expect(momentum?.momentumZScore).toBeNull();
    });

    it('returns null for a perfectly flat baseline', () => {
      // Every bucket identical means no scale to measure a deviation against —
      // the same reason `zScore` refuses a flat sample.
      const [momentum] = computeThemeMomentum(steadyBaseline(), options);

      expect(momentum?.momentumZScore).toBeNull();
      expect(momentum?.sampleSize).toBe(BASELINE_BUCKETS);
    });
  });

  describe('detection', () => {
    it('scores a burst above a mostly-silent baseline as a breakout', () => {
      const baseline = steadyBaseline();
      // Drop one baseline hour so the sample is not perfectly flat, then add a
      // burst inside the recent window.
      baseline.pop();
      const burst = Array.from({ length: 40 }, (_, index) =>
        mention(index % 20, { symbol: `SYM${index % 5}` }),
      );

      const [momentum] = computeThemeMomentum([...baseline, ...burst], options);

      expect(momentum?.momentumZScore).not.toBeNull();
      expect(momentum!.momentumZScore!).toBeGreaterThan(2);
    });

    it('does not flag a theme that has always been this busy', () => {
      const baseline = steadyBaseline();
      baseline.pop();
      const recent = Array.from({ length: 24 }, (_, index) =>
        mention(index, { symbol: `SYM${index % 5}` }),
      );

      const [momentum] = computeThemeMomentum(
        [...baseline, ...recent],
        options,
      );

      // One article an hour now, roughly one an hour before. Level is high;
      // momentum is not, and momentum is what is being measured.
      expect(momentum!.momentumZScore!).toBeLessThan(2);
    });
  });

  describe('isEmerging', () => {
    const momentum = {
      themeSlug: 'data-centre-buildout',
      articleCount: 20,
      distinctSymbols: 4,
      symbols: ['AMD', 'AVGO', 'NVDA', 'VRT'],
      meanSentiment: 0.4,
      momentumZScore: 3.1,
      sampleSize: 144,
    };

    it('is true when both the rate and the breadth clear their bars', () => {
      expect(isEmerging(momentum, 2, 3)).toBe(true);
    });

    it('is inclusive at the z-score threshold', () => {
      expect(isEmerging({ ...momentum, momentumZScore: 2 }, 2, 3)).toBe(true);
    });

    it('is false for one loud company', () => {
      // A theme naming a single symbol is a company, not a trend.
      expect(
        isEmerging(
          { ...momentum, distinctSymbols: 1, symbols: ['NVDA'] },
          2,
          3,
        ),
      ).toBe(false);
    });

    it('is false when momentum is unknown', () => {
      expect(isEmerging({ ...momentum, momentumZScore: null }, 2, 3)).toBe(
        false,
      );
    });
  });
});
