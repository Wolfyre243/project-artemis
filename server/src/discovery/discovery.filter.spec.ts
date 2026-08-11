import type { ScreenerCandidate } from '@artemis/shared';
import {
  evaluateCandidate,
  sectorRelativeScore,
  structuralRejection,
  type FilterContext,
} from './discovery.filter';

const thresholds = {
  minPrice: 3,
  minAvgVolume: 500_000,
  minMarketCap: 300_000_000,
  sectorRelativeMultiplier: 2,
  absoluteMoveThreshold: 5,
};

const candidate = (
  overrides: Partial<ScreenerCandidate> = {},
): ScreenerCandidate => ({
  symbol: 'TEST',
  price: 42,
  percentChange: 8,
  volume: 2_000_000,
  avgVolume: 1_000_000,
  marketCap: 5_000_000_000,
  sector: 'Technology',
  industry: null,
  exchange: 'NASDAQ',
  name: 'Test Corp',
  source: 'alpaca',
  ...overrides,
});

const context = (overrides: Partial<FilterContext> = {}): FilterContext => ({
  thresholds,
  sectorStats: {
    medianAbsPercentChange: 2,
    averagePercentChange: null,
    medianRelativeVolume: 1,
    sampleSize: 20,
  },
  tracked: new Set<string>(),
  ...overrides,
});

describe('evaluateCandidate', () => {
  it('admits a liquid symbol moving well above its sector', () => {
    const verdict = evaluateCandidate(candidate(), context());

    expect(verdict.admitted).toBe(true);
  });

  it('rejects a symbol already being tracked', () => {
    const verdict = evaluateCandidate(
      candidate(),
      context({ tracked: new Set(['TEST']) }),
    );

    expect(verdict).toEqual({ admitted: false, reason: 'already_tracked' });
  });

  it('rejects OTC listings', () => {
    const verdict = evaluateCandidate(
      candidate({ exchange: 'OTC' }),
      context(),
    );

    expect(verdict).toEqual({ admitted: false, reason: 'exchange' });
  });

  it('accepts both MIC codes and provider short names for major venues', () => {
    for (const exchange of ['XNAS', 'NASDAQ', 'nyse', ' NYSEARCA ']) {
      expect(
        evaluateCandidate(candidate({ exchange }), context()).admitted,
      ).toBe(true);
    }
  });

  it('rejects penny stocks', () => {
    const verdict = evaluateCandidate(candidate({ price: 1.2 }), context());

    expect(verdict).toEqual({ admitted: false, reason: 'price_floor' });
  });

  it('treats an unknown price as failing the floor, not as passing it', () => {
    const verdict = evaluateCandidate(candidate({ price: null }), context());

    expect(verdict).toEqual({ admitted: false, reason: 'price_floor' });
  });

  it('falls back to today volume when no average is available', () => {
    const verdict = evaluateCandidate(
      candidate({ avgVolume: null, volume: 900_000 }),
      context(),
    );

    expect(verdict.admitted).toBe(true);
  });

  it('rejects illiquid symbols', () => {
    const verdict = evaluateCandidate(
      candidate({ avgVolume: 10_000, volume: 12_000 }),
      context(),
    );

    expect(verdict).toEqual({ admitted: false, reason: 'volume_floor' });
  });

  it('treats an unknown market cap as failing the floor', () => {
    const verdict = evaluateCandidate(
      candidate({ marketCap: null }),
      context(),
    );

    expect(verdict).toEqual({ admitted: false, reason: 'market_cap_floor' });
  });

  it('rejects a candidate with no move data at all', () => {
    const verdict = evaluateCandidate(
      candidate({ percentChange: null }),
      context(),
    );

    expect(verdict).toEqual({ admitted: false, reason: 'no_move_data' });
  });

  it('rejects a move that is ordinary for its sector', () => {
    // 3% against a 2% median needs 4% to clear the 2x multiplier.
    const verdict = evaluateCandidate(
      candidate({ percentChange: 3 }),
      context(),
    );

    expect(verdict).toEqual({ admitted: false, reason: 'move_too_small' });
  });

  it('judges the same move differently in a calm and a volatile sector', () => {
    const move = candidate({ percentChange: 4.5 });

    const calm = evaluateCandidate(
      move,
      context({
        sectorStats: {
          medianAbsPercentChange: 1,
          averagePercentChange: null,
          medianRelativeVolume: null,
          sampleSize: 30,
        },
      }),
    );
    const volatile = evaluateCandidate(
      move,
      context({
        sectorStats: {
          medianAbsPercentChange: 6,
          averagePercentChange: null,
          medianRelativeVolume: null,
          sampleSize: 30,
        },
      }),
    );

    expect(calm.admitted).toBe(true);
    expect(volatile.admitted).toBe(false);
  });

  it('counts falls as well as rises', () => {
    const verdict = evaluateCandidate(
      candidate({ percentChange: -9 }),
      context(),
    );

    expect(verdict.admitted).toBe(true);
  });

  it('falls back to the absolute threshold with no usable sector median', () => {
    const noStats = context({ sectorStats: null });

    expect(
      evaluateCandidate(candidate({ percentChange: 6 }), noStats).admitted,
    ).toBe(true);
    expect(evaluateCandidate(candidate({ percentChange: 4 }), noStats)).toEqual(
      { admitted: false, reason: 'move_too_small' },
    );
  });

  it('subtracts sector drift, so a rally does not admit the whole sector', () => {
    // 6% in a sector that rose 5% is 1% of the stock's own doing, which is
    // under the 2 x 2% bar; the same 6% in a flat sector clears it easily.
    const drifting = context({
      sectorStats: {
        medianAbsPercentChange: 2,
        averagePercentChange: 5,
        medianRelativeVolume: null,
        sampleSize: 30,
      },
    });

    expect(
      evaluateCandidate(candidate({ percentChange: 6 }), drifting),
    ).toEqual({ admitted: false, reason: 'move_too_small' });
    expect(
      evaluateCandidate(candidate({ percentChange: 6 }), context()).admitted,
    ).toBe(true);
  });

  it('counts a stock that held firm while its sector sold off', () => {
    const selloff = context({
      sectorStats: {
        medianAbsPercentChange: 2,
        averagePercentChange: -6,
        medianRelativeVolume: null,
        sampleSize: 30,
      },
    });

    // Flat on a day its sector fell 6% is a 6% excess move.
    expect(
      evaluateCandidate(candidate({ percentChange: 0 }), selloff).admitted,
    ).toBe(true);
  });

  it('falls back rather than dividing by a zero median', () => {
    const flat = context({
      sectorStats: {
        medianAbsPercentChange: 0,
        averagePercentChange: null,
        medianRelativeVolume: null,
        sampleSize: 30,
      },
    });

    expect(evaluateCandidate(candidate({ percentChange: 4 }), flat)).toEqual({
      admitted: false,
      reason: 'move_too_small',
    });
  });
});

describe('structuralRejection', () => {
  const tracked = new Set(['KNOWN']);

  it('passes a candidate worth spending a profile lookup on', () => {
    expect(structuralRejection(candidate(), thresholds, tracked)).toBeNull();
  });

  it('rejects on the checks that need no provider data', () => {
    expect(
      structuralRejection(candidate({ symbol: 'KNOWN' }), thresholds, tracked),
    ).toBe('already_tracked');
    expect(
      structuralRejection(candidate({ exchange: 'OTC' }), thresholds, tracked),
    ).toBe('exchange');
    expect(
      structuralRejection(candidate({ price: 0.4 }), thresholds, tracked),
    ).toBe('price_floor');
  });

  it('does not reject on data only a profile lookup could supply', () => {
    // Market cap and average volume are exactly what the lookup fills in, so
    // pre-filtering on them would reject every unclassified candidate.
    expect(
      structuralRejection(
        candidate({ marketCap: null, avgVolume: null, volume: null }),
        thresholds,
        tracked,
      ),
    ).toBeNull();
  });
});

describe('market-wide fallback', () => {
  const marketStats = {
    medianAbsPercentChange: 4,
    averagePercentChange: null,
    medianRelativeVolume: null,
    sampleSize: 40,
  };

  it('uses the whole-scan median when the sector sample is too thin', () => {
    const thinSector = context({ sectorStats: null, marketStats });

    // 4 x 2 = 8 required, so 9 clears and 7 does not — and neither answer
    // comes from the 5% absolute fallback.
    expect(
      evaluateCandidate(candidate({ percentChange: 9 }), thinSector).admitted,
    ).toBe(true);
    expect(
      evaluateCandidate(candidate({ percentChange: 7 }), thinSector),
    ).toEqual({ admitted: false, reason: 'move_too_small' });
  });

  it('still prefers the sector median when there is one', () => {
    const both = context({ marketStats });

    // Sector median 2 (bar of 4) beats market median 4 (bar of 8).
    expect(
      evaluateCandidate(candidate({ percentChange: 5 }), both).admitted,
    ).toBe(true);
  });

  it('falls through to the absolute threshold when neither is usable', () => {
    const nothing = context({ sectorStats: null, marketStats: null });

    expect(
      evaluateCandidate(candidate({ percentChange: 6 }), nothing).admitted,
    ).toBe(true);
    expect(evaluateCandidate(candidate({ percentChange: 4 }), nothing)).toEqual(
      { admitted: false, reason: 'move_too_small' },
    );
  });
});

describe('sectorRelativeScore', () => {
  it('scores a move exactly at the sector median as neutral', () => {
    expect(sectorRelativeScore(3, 3)).toBe(50);
  });

  it('scores above neutral for an outsized move', () => {
    expect(sectorRelativeScore(9, 3)).toBeGreaterThan(70);
  });

  it('keeps ranking beyond the point a clamp would flatten', () => {
    expect(sectorRelativeScore(30, 3)).toBeGreaterThan(
      sectorRelativeScore(15, 3) as number,
    );
  });

  it('stays inside 0-100', () => {
    expect(sectorRelativeScore(1_000, 0.1)).toBeLessThanOrEqual(100);
    expect(sectorRelativeScore(0, 5)).toBeGreaterThanOrEqual(0);
  });

  it('has no opinion without a usable median', () => {
    expect(sectorRelativeScore(5, null)).toBeNull();
    expect(sectorRelativeScore(5, 0)).toBeNull();
  });
});
