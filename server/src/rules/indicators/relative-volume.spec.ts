import { bucketBarVolumes, relativeVolume } from './relative-volume';

const MINUTE = 60_000;

/** `count` one-minute bars ending at `endTime`, each with the given volume. */
const bars = (volumes: number[], endTime = 0) =>
  volumes.map((volume, index) => ({
    openTime: endTime + index * MINUTE,
    volume,
  }));

describe('bucketBarVolumes', () => {
  it('sums bars into fixed-width windows, oldest first', () => {
    const windows = bucketBarVolumes(bars([1, 2, 3, 4, 5, 6], 0), 3 * MINUTE);

    expect(windows.map((window) => window.volume)).toEqual([6, 15]);
  });

  it('aligns windows to absolute time, not to the first bar', () => {
    // Starting mid-window must not shift every later boundary.
    const windows = bucketBarVolumes(
      [
        { openTime: 2 * MINUTE, volume: 10 },
        { openTime: 3 * MINUTE, volume: 20 },
      ],
      3 * MINUTE,
    );

    expect(windows).toEqual([
      { openTime: 0, volume: 10 },
      { openTime: 3 * MINUTE, volume: 20 },
    ]);
  });

  it('skips bars with unusable volume rather than treating them as zero', () => {
    const windows = bucketBarVolumes(
      [
        { openTime: 0, volume: 10 },
        { openTime: MINUTE, volume: Number.NaN },
        { openTime: 2 * MINUTE, volume: -5 },
      ],
      3 * MINUTE,
    );

    expect(windows).toEqual([{ openTime: 0, volume: 10 }]);
  });

  it('returns nothing for a non-positive window', () => {
    expect(bucketBarVolumes(bars([1, 2]), 0)).toEqual([]);
  });
});

describe('relativeVolume', () => {
  const windows = (volumes: number[]) =>
    volumes.map((volume, index) => ({ openTime: index * MINUTE, volume }));

  it('reports the current window against the median of the rest', () => {
    expect(relativeVolume(windows([10, 10, 10, 10, 50]), 4)).toBe(5);
  });

  it('has no opinion without enough comparison windows', () => {
    expect(relativeVolume(windows([10, 10, 50]), 4)).toBeNull();
  });

  it('excludes the current window from its own baseline', () => {
    // Were the spike included, the median would rise and the reading would
    // understate exactly the event it exists to catch.
    expect(relativeVolume(windows([10, 10, 10, 100]), 3)).toBe(10);
  });

  it('is not neutered by one earlier spike, unlike a mean baseline', () => {
    // Mean baseline would be 32.5 and give ~3x; the median gives 10x.
    expect(relativeVolume(windows([10, 10, 10, 100, 100]), 4)).toBe(10);
  });

  it('has no opinion when the baseline is entirely zero', () => {
    expect(relativeVolume(windows([0, 0, 0, 0, 500]), 4)).toBeNull();
  });

  it('reports below 1 for a quiet window, rather than clamping', () => {
    expect(relativeVolume(windows([100, 100, 100, 100, 25]), 4)).toBe(0.25);
  });

  it('has no opinion on an empty history', () => {
    expect(relativeVolume([], 1)).toBeNull();
  });
});
