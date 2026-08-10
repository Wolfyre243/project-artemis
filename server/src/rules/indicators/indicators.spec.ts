import {
  averageSentiment,
  averageVolume,
  countWithin,
  ema,
  meanAndStdDev,
  percentChange,
  percentMoveOverWindow,
  rsi,
  sma,
  volumeRatio,
  zScore,
} from './index';

describe('percentChange / percentMoveOverWindow', () => {
  it('computes a positive move', () => {
    expect(percentChange(100, 103)).toBeCloseTo(3, 10);
  });

  it('computes a negative move', () => {
    expect(percentChange(200, 190)).toBeCloseTo(-5, 10);
  });

  it('returns null for a non-positive base instead of Infinity', () => {
    expect(percentChange(0, 10)).toBeNull();
    expect(percentChange(-5, 10)).toBeNull();
  });

  it('reads the window from first to last, ignoring the path between', () => {
    expect(percentMoveOverWindow([50, 80, 20, 55])).toBeCloseTo(10, 10);
  });

  it('returns null for an empty window', () => {
    expect(percentMoveOverWindow([])).toBeNull();
  });

  it('returns 0 for a single-point window', () => {
    expect(percentMoveOverWindow([42])).toBe(0);
  });
});

describe('sma', () => {
  it('averages only the most recent `period` values', () => {
    expect(sma([1, 2, 3, 4, 5, 6], 3)).toBeCloseTo(5, 10); // (4+5+6)/3
  });

  it('uses the whole series when it is exactly `period` long', () => {
    expect(sma([2, 4, 6], 3)).toBeCloseTo(4, 10);
  });

  it('refuses to average an incomplete window', () => {
    expect(sma([1, 2], 3)).toBeNull();
  });

  it('rejects a non-positive period', () => {
    expect(sma([1, 2, 3], 0)).toBeNull();
  });
});

describe('ema', () => {
  // Seeded with SMA(first 5) = 3, then smoothed with k = 2/6 across 6..10.
  it('matches a hand-computed EMA', () => {
    expect(ema([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5)).toBeCloseTo(8, 6);
  });

  it('equals the SMA when the series is exactly `period` long', () => {
    expect(ema([2, 4, 6], 3)).toBeCloseTo(4, 10);
  });

  it('weights recent values more heavily than the SMA does', () => {
    const values = [10, 10, 10, 10, 20];
    const emaValue = ema(values, 4);
    const smaValue = sma(values, 4);
    expect(emaValue).not.toBeNull();
    expect(smaValue).not.toBeNull();
    expect(emaValue as number).toBeGreaterThan(smaValue as number);
  });

  it('refuses an incomplete window', () => {
    expect(ema([1, 2], 5)).toBeNull();
  });
});

describe('rsi', () => {
  /**
   * Wilder's published example series (New Concepts in Technical Trading
   * Systems). The book prints 70.53 because it rounds intermediate averages to
   * two decimals; computed at full precision — as TA-Lib and every charting
   * package do — the value is 70.46.
   */
  const wilderCloses = [
    44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89,
    46.03, 45.61, 46.28, 46.28,
  ];

  it('reproduces the reference series', () => {
    expect(rsi(wilderCloses, 14)).toBeCloseTo(70.4641, 3);
  });

  it('continues correctly with Wilder smoothing', () => {
    expect(rsi([...wilderCloses, 46.0], 14)).toBeCloseTo(66.2496, 3);
    expect(rsi([...wilderCloses, 46.0, 46.03], 14)).toBeCloseTo(66.4809, 3);
  });

  it('saturates at 100 when there are no down moves', () => {
    const rising = Array.from({ length: 20 }, (_, index) => 10 + index);
    expect(rsi(rising, 14)).toBe(100);
  });

  it('saturates at 0 when there are no up moves', () => {
    const falling = Array.from({ length: 20 }, (_, index) => 40 - index);
    expect(rsi(falling, 14)).toBe(0);
  });

  it('reports 50 for a perfectly flat series rather than dividing by zero', () => {
    expect(rsi(new Array(20).fill(25), 14)).toBe(50);
  });

  it('needs period + 1 closes', () => {
    expect(rsi(wilderCloses.slice(0, 14), 14)).toBeNull();
    expect(rsi(wilderCloses.slice(0, 15), 14)).not.toBeNull();
  });
});

describe('volumeRatio / averageVolume', () => {
  it('expresses current volume as a multiple of the baseline', () => {
    expect(volumeRatio(3_000, 1_000)).toBeCloseTo(3, 10);
  });

  it('returns null for a zero baseline instead of Infinity', () => {
    expect(volumeRatio(3_000, 0)).toBeNull();
  });

  it('averages the baseline buckets', () => {
    expect(averageVolume([100, 200, 300])).toBeCloseTo(200, 10);
  });

  it('returns null with no baseline buckets', () => {
    expect(averageVolume([])).toBeNull();
  });

  it('rejects negative volume as corrupt data', () => {
    expect(averageVolume([100, -50])).toBeNull();
  });
});

describe('countWithin', () => {
  const now = 1_700_000_000_000;
  const minute = 60_000;

  it('counts only timestamps inside the window', () => {
    const timestamps = [
      now - 30 * minute, // outside a 15m window
      now - 10 * minute,
      now - minute,
      now,
    ];
    expect(countWithin(timestamps, 15 * minute, now)).toBe(3);
  });

  it('includes the exact window edge', () => {
    expect(countWithin([now - 15 * minute], 15 * minute, now)).toBe(1);
  });

  it('excludes timestamps in the future', () => {
    expect(countWithin([now + minute], 15 * minute, now)).toBe(0);
  });

  it('returns 0 for a non-positive window', () => {
    expect(countWithin([now], 0, now)).toBe(0);
  });
});

describe('averageSentiment', () => {
  it('ignores articles with no score', () => {
    expect(averageSentiment([0.5, null, -0.1])).toBeCloseTo(0.2, 10);
  });

  it('returns null when nothing carries a score', () => {
    expect(averageSentiment([null, null])).toBeNull();
  });
});

describe('zScore', () => {
  it('measures deviation in standard deviations', () => {
    // mean 5, population stdDev 2 -> (8-5)/2 = 1.5
    expect(zScore(8, [2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(1.5, 10);
  });

  it('returns null for a flat sample', () => {
    expect(zScore(5, [3, 3, 3])).toBeNull();
  });

  it('returns null for an empty sample', () => {
    expect(zScore(5, [])).toBeNull();
  });

  it('exposes mean and population standard deviation', () => {
    expect(meanAndStdDev([2, 4, 4, 4, 5, 5, 7, 9])).toEqual({
      mean: 5,
      stdDev: 2,
    });
  });
});
