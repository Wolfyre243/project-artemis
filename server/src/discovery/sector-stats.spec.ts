import { computeSectorStats, median, type SectorSample } from './sector-stats';

const sample = (
  symbol: string,
  percentChange: number | null,
  relativeVolume: number | null = null,
): SectorSample => ({ symbol, percentChange, relativeVolume });

describe('median', () => {
  it('returns the middle value of an odd-length sample', () => {
    expect(median([3, 1, 2])).toBe(2);
  });

  it('averages the two middle values of an even-length sample', () => {
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it('has no opinion on an empty sample', () => {
    expect(median([])).toBeNull();
  });

  it('is not dragged by a single extreme value, unlike a mean', () => {
    // The mean here is 62.2; the median reports what the sector actually did.
    expect(median([1, 2, 3, 5, 300])).toBe(3);
  });
});

describe('computeSectorStats', () => {
  it('returns null medians below the minimum sample size', () => {
    const stats = computeSectorStats([sample('A', 2), sample('B', 3)], 5);

    expect(stats.medianAbsPercentChange).toBeNull();
    expect(stats.sampleSize).toBe(2);
  });

  it('uses absolute moves, so a falling sector is not read as calm', () => {
    const stats = computeSectorStats(
      [
        sample('A', -6),
        sample('B', -4),
        sample('C', -5),
        sample('D', -5),
        sample('E', -5),
      ],
      5,
    );

    expect(stats.medianAbsPercentChange).toBe(5);
  });

  it('ignores symbols the provider gave no move for', () => {
    const stats = computeSectorStats(
      [sample('A', 1), sample('B', null), sample('C', 3), sample('D', null)],
      2,
    );

    expect(stats.medianAbsPercentChange).toBe(2);
    // Sample size counts every symbol seen, not just the usable ones.
    expect(stats.sampleSize).toBe(4);
  });

  it('discards non-positive relative volumes rather than averaging them in', () => {
    const stats = computeSectorStats(
      [
        sample('A', 1, 2),
        sample('B', 1, 0),
        sample('C', 1, 4),
        sample('D', 1, -1),
      ],
      2,
    );

    expect(stats.medianRelativeVolume).toBe(3);
  });

  it('passes sector drift through rather than deriving it', () => {
    // Drift comes from a market-wide provider figure. Deriving it from this
    // sample would be circular: the sample is a movers list.
    const stats = computeSectorStats([sample('A', 9)], 1, -1.4);

    expect(stats.averagePercentChange).toBe(-1.4);
    expect(stats.medianAbsPercentChange).toBe(9);
  });

  it('defaults drift to null when the provider figure is unavailable', () => {
    expect(computeSectorStats([sample('A', 9)], 1).averagePercentChange).toBe(
      null,
    );
  });

  it('has no opinion on an empty sector', () => {
    const stats = computeSectorStats([], 1);

    expect(stats.medianAbsPercentChange).toBeNull();
    expect(stats.medianRelativeVolume).toBeNull();
    expect(stats.sampleSize).toBe(0);
  });
});
