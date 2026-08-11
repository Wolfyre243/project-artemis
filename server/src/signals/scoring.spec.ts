import {
  computeScore,
  HALF_LIFE_MS,
  toBuyRating,
  type ScorableSignal,
} from './scoring';

const now = 1_786_000_000_000;

const signal = (overrides: Partial<ScorableSignal> = {}): ScorableSignal => ({
  ruleType: 'pct_move',
  direction: 'bullish',
  triggeredAt: now,
  ...overrides,
});

describe('computeScore', () => {
  it('returns null with no signals rather than a neutral 50', () => {
    expect(computeScore([], now)).toBeNull();
  });

  it('scores bullish evidence above 50 and bearish below', () => {
    expect(computeScore([signal()], now)).toBeGreaterThan(50);
    expect(computeScore([signal({ direction: 'bearish' })], now)).toBeLessThan(
      50,
    );
  });

  it('treats neutral signals as no evidence either way', () => {
    expect(computeScore([signal({ direction: 'neutral' })], now)).toBeCloseTo(
      50,
      10,
    );
  });

  it('nets opposing signals of equal weight back to neutral', () => {
    const score = computeScore(
      [signal(), signal({ direction: 'bearish' })],
      now,
    );
    expect(score).toBeCloseTo(50, 10);
  });

  it('weights a price rule above a news-flow rule', () => {
    const price = computeScore([signal({ ruleType: 'pct_move' })], now);
    const news = computeScore([signal({ ruleType: 'headline_spike' })], now);
    expect(price as number).toBeGreaterThan(news as number);
  });

  it('halves the contribution of a signal one half-life old', () => {
    const fresh = (computeScore([signal()], now) as number) - 50;
    const aged =
      (computeScore(
        [signal({ triggeredAt: now - HALF_LIFE_MS })],
        now,
      ) as number) - 50;

    // tanh is near-linear this close to the origin, so the halving is visible.
    expect(aged).toBeLessThan(fresh);
    expect(aged / fresh).toBeCloseTo(0.5, 1);
  });

  it('stays inside 0-100 no matter how much evidence piles up', () => {
    const many = Array.from({ length: 50 }, () => signal());
    const score = computeScore(many, now) as number;
    expect(score).toBeGreaterThan(90);
    expect(score).toBeLessThanOrEqual(100);
  });
});

describe('computeScore with sector context', () => {
  const calm = { sectorMedianAbsMove: 1, symbolAbsMove: 6 };
  const violent = { sectorMedianAbsMove: 6, symbolAbsMove: 1 };

  it('is unchanged when no context is supplied', () => {
    expect(computeScore([signal()], now)).toBe(
      computeScore([signal()], now, undefined),
    );
  });

  it('is unchanged when the sector has no usable median', () => {
    const baseline = computeScore([signal()], now);

    expect(
      computeScore([signal()], now, {
        sectorMedianAbsMove: null,
        symbolAbsMove: 6,
      }),
    ).toBe(baseline);
    expect(
      computeScore([signal()], now, {
        sectorMedianAbsMove: 0,
        symbolAbsMove: 6,
      }),
    ).toBe(baseline);
  });

  it('scores an outsized move for its sector above an ordinary one', () => {
    const standout = computeScore([signal()], now, calm) as number;
    const ordinary = computeScore([signal()], now, violent) as number;

    expect(standout).toBeGreaterThan(ordinary);
  });

  it('bounds the multiplier, so a near-flat sector cannot run away', () => {
    const extreme = computeScore([signal()], now, {
      sectorMedianAbsMove: 0.0001,
      symbolAbsMove: 10,
    }) as number;
    const capped = computeScore([signal()], now, {
      sectorMedianAbsMove: 1,
      symbolAbsMove: 2,
    }) as number;

    // Both hit the 2x ceiling, so they score identically.
    expect(extreme).toBeCloseTo(capped, 10);
  });

  it('does not scale news rules, which are not sector-relative', () => {
    const newsOnly = [signal({ ruleType: 'headline_spike' })];

    expect(computeScore(newsOnly, now, calm)).toBe(
      computeScore(newsOnly, now, violent),
    );
  });

  it('still returns null with no signals, context or not', () => {
    expect(computeScore([], now, calm)).toBeNull();
  });
});

describe('toBuyRating', () => {
  it('buckets the range', () => {
    expect(toBuyRating(5)).toBe('strong_sell');
    expect(toBuyRating(30)).toBe('sell');
    expect(toBuyRating(50)).toBe('hold');
    expect(toBuyRating(75)).toBe('buy');
    expect(toBuyRating(95)).toBe('strong_buy');
  });

  it('puts the neutral band edges in hold', () => {
    expect(toBuyRating(40)).toBe('hold');
    expect(toBuyRating(60)).toBe('hold');
  });
});
