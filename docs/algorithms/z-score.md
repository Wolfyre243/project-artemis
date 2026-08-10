# Z-score

**Implementation:** `server/src/rules/indicators/z-score.ts` **Rule type:**
`mention_spike`, and the Phase 3 scoring model

## Formula

```
mean   = (1/n) * Σ v[i]
stdDev = sqrt( (1/n) * Σ (v[i] - mean)^2 )     # population, not sample
z      = (value - mean) / stdDev
```

## Intuition

A z-score converts "is this big?" into "is this unusual?" — measuring distance
from the mean in units of the series' own volatility. A 2% move is enormous for
a utility and unremarkable for a biotech; both become directly comparable once
divided by their own standard deviation.

This is what makes it the right tool for ranking across tickers, which is why it
underpins the broad-market `mention_spike` rule and will underpin
cross-sectional scoring in Phase 3.

## Parameters used

The population standard deviation (dividing by `n`, not `n-1`) is used
deliberately: the window _is_ the thing being described, not a sample drawn from
a larger population whose variance is being estimated.

## Limitations

- **Assumes a roughly symmetric distribution.** Financial returns are fat-tailed
  and skewed; a z-score of 3 occurs far more often in markets than a normal
  distribution predicts, so it is not the "1-in-370 event" the textbook implies.
- **Both inputs are contaminated by the outlier.** A single extreme value pulls
  the mean toward itself _and_ inflates the standard deviation, shrinking its
  own z-score. Robust variants (median and MAD) resist this; Artemis does not
  use them yet.
- **Flat samples have no scale.** When every value is identical the standard
  deviation is 0 and the score is undefined. The implementation returns `null`
  rather than `Infinity`.
- **Short windows are unstable.** With a handful of points, the standard
  deviation swings enough that the z-score says more about window length than
  about the market.
