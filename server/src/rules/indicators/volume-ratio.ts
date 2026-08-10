/**
 * How unusual current volume is, as a multiple of its recent average.
 *
 * See `docs/algorithms/volume-ratio.md`.
 */
export function volumeRatio(
  currentVolume: number,
  baselineVolume: number,
): number | null {
  if (!Number.isFinite(currentVolume) || !Number.isFinite(baselineVolume)) {
    return null;
  }
  // A zero baseline means "we have never seen volume here" — that is missing
  // data, not an infinite spike.
  if (baselineVolume <= 0) return null;
  return currentVolume / baselineVolume;
}

/**
 * Mean volume per bucket, used as the baseline. Callers pass the *preceding*
 * buckets only: including the current bucket dilutes the very spike being
 * measured, which is the classic way this indicator gets neutered.
 */
export function averageVolume(volumes: readonly number[]): number | null {
  if (volumes.length === 0) return null;

  let total = 0;
  for (const volume of volumes) {
    if (!Number.isFinite(volume) || volume < 0) return null;
    total += volume;
  }
  return total / volumes.length;
}
