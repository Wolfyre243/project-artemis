# Exponential moving average (EMA)

**Implementation:** `server/src/rules/indicators/ema.ts` **Rule type:**
`sma_cross` (as the optional fast leg)

## Formula

```
k        = 2 / (p + 1)                 # smoothing factor
EMA[p]   = SMA(v[0..p-1], p)           # seed
EMA[i]   = v[i] * k + EMA[i-1] * (1-k) # for every value after the seed
```

## Intuition

Each new value takes a fixed share `k` of the average and the old average keeps
the rest. Weights therefore decay geometrically into the past: nothing ever
fully leaves the calculation, but old values matter exponentially less.

Compared with an [SMA](./sma.md) of the same period, an EMA turns sooner after a
change in direction and has no drop-off artefact when an old value exits a
window — because no value ever exits.

`k = 2/(p+1)` is convention, chosen so an EMA of period `p` has roughly the same
"centre of mass" as an SMA of period `p`, making the two comparable.

## Parameters used

Seeded with `SMA(first p values)`, which is what charting packages do.
Alternative seedings (first value, or zero) converge to the same series but
differ for the first few periods — enough to change whether an early crossover
fires.

## Limitations

- **Still lags**, just less than an SMA. It cannot anticipate a reversal.
- **Seed sensitivity.** With only slightly more than `p` values, the result is
  mostly the seed. The implementation requires at least `p` values and returns
  `null` below that, but callers should prefer feeding it well over `p`.
- **No variance information.** Like any average, it says where the centre is and
  nothing about how noisy the series around it is. Pair with
  [z-score](./z-score.md) when that matters.
