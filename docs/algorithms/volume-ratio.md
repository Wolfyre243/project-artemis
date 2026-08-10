# Volume ratio

**Implementation:** `server/src/rules/indicators/volume-ratio.ts` **Rule type:**
`volume_ratio`

## Formula

```
averageVolume(buckets) = mean(volume of each preceding bucket)
volumeRatio            = currentBucketVolume / averageVolume
```

## Intuition

Price alone does not say whether anyone participated. Volume does. A ratio of
3.0 means three times as many shares changed hands in this bucket as in a
typical recent one — which is the fingerprint of news, an institutional order,
or a squeeze, rather than ordinary two-sided trading.

Volume is also the standard confirmation filter: a price move on high volume is
usually treated as more durable than the same move on thin volume.

## Parameters used

Seeded rule `Volume spike`: `windowMinutes: 20`, `ratioThreshold: 2.0`. The
baseline is the mean of the _preceding_ buckets in the window, excluding the
current one — including it would dilute the very spike being measured.

## Limitations

- **Intraday volume is not stationary.** The open and the close routinely carry
  several times midday volume. A flat threshold therefore fires constantly at
  09:30 and 15:55 and almost never at noon. A proper fix is a
  time-of-day-normalised baseline (compare 10:05 today with 10:05 on prior
  days); Artemis does not do this yet.
- **A short baseline is a fragile baseline.** With only a handful of preceding
  buckets, one quiet minute inflates every subsequent ratio.
- **Zero baseline.** An illiquid symbol with no trades in the baseline window
  would give a division by zero; the implementation returns `null` (missing
  data) rather than reporting an infinite spike.
- **Provider dependence.** Free-tier feeds sample trades rather than delivering
  the full tape, so absolute volume is not comparable across providers. The
  ratio is comparatively robust to this, which is why the rule uses a ratio.
