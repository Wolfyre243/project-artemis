/**
 * Relative volume (RVOL) — how heavy the current window is against a typical
 * window of the same length.
 *
 * See `docs/algorithms/relative-volume.md`.
 *
 * The distinction from `volumeRatio` matters, because the two look similar:
 *
 * - `volumeRatio` compares one bucket against the *mean of the buckets
 *   immediately before it*. It answers "did volume just jump?" and it is
 *   sensitive to exactly one thing changing right now.
 * - RVOL compares the current window against the *median of every comparable
 *   window in the available history*. It answers "is this session unusual for
 *   this stock?", and using the median means a single earlier spike does not
 *   quietly raise the bar for the rest of the day.
 *
 * A discovery scanner needs the second question. A stock that gapped at the
 * open and has been heavy ever since has a boring `volumeRatio` — every bucket
 * resembles the one before it — while its RVOL stays high, which is the honest
 * reading.
 */

/** Total volume per fixed-width window, oldest first. */
export interface VolumeWindow {
  /** Epoch milliseconds at which the window opened. */
  openTime: number;
  volume: number;
}

/**
 * Groups bar volumes into fixed-width windows.
 *
 * Windows are aligned to absolute time rather than to the first bar, so the
 * same clock minutes fall in the same bucket across every call — otherwise the
 * comparison set shifts underneath the indicator as history scrolls.
 */
export function bucketBarVolumes(
  bars: readonly { openTime: number; volume: number }[],
  windowMs: number,
): VolumeWindow[] {
  if (windowMs <= 0) return [];

  const totals = new Map<number, number>();

  for (const bar of bars) {
    if (!Number.isFinite(bar.volume) || bar.volume < 0) continue;
    const openTime = Math.floor(bar.openTime / windowMs) * windowMs;
    totals.set(openTime, (totals.get(openTime) ?? 0) + bar.volume);
  }

  return [...totals]
    .map(([openTime, volume]) => ({ openTime, volume }))
    .sort((a, b) => a.openTime - b.openTime);
}

/**
 * Current window volume divided by the median of the preceding windows.
 *
 * Returns null — never a guess — when there is too little history, when the
 * baseline is zero, or when the sample is entirely flat. All three mean "no
 * opinion", which is the same discipline every other indicator here follows.
 *
 * The current window is excluded from its own baseline. Including it is the
 * classic way this indicator gets neutered: a big enough spike drags the
 * median up far enough to stop looking like a spike.
 */
export function relativeVolume(
  windows: readonly VolumeWindow[],
  minimumSamples: number,
): number | null {
  if (windows.length < minimumSamples + 1) return null;

  const current = windows[windows.length - 1];
  if (current === undefined) return null;

  const baseline = medianOf(
    windows.slice(0, -1).map((window) => window.volume),
  );
  if (baseline === null || baseline <= 0) return null;

  return current.volume / baseline;
}

/**
 * Median rather than mean, for the same reason the sector aggregates use one:
 * a single earlier spike would drag a mean far enough to hide everything after
 * it, and the days with spikes are the days this has to work.
 */
export function medianOf(values: readonly number[]): number | null {
  const usable = values.filter((value) => Number.isFinite(value) && value >= 0);
  if (usable.length === 0) return null;

  const sorted = [...usable].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) return sorted[middle] ?? null;

  const lower = sorted[middle - 1];
  const upper = sorted[middle];
  if (lower === undefined || upper === undefined) return null;
  return (lower + upper) / 2;
}
