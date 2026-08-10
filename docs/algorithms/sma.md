# Simple moving average (SMA)

**Implementation:** `server/src/rules/indicators/sma.ts` **Rule type:**
`sma_cross`

## Formula

```
SMA(values, p) = (v[n-p+1] + ... + v[n]) / p
```

The mean of the most recent `p` values. Every value in the window carries
identical weight; everything older carries none.

## Intuition

A moving average is a low-pass filter: it removes the tick-by-tick noise and
leaves the direction. Price above its moving average is the simplest possible
statement of "trending up".

Two SMAs of different lengths give the classic crossover: when the fast average
crosses above the slow one, recent prices have pulled away from the longer-run
mean upward, which trend-followers read as the start of a move.

## Parameters used

`sma_cross` rules take `fastPeriod` and `slowPeriod` and fire on the bar where
the sign of `fast - slow` changes. Direction is `bullish` on an upward cross and
`bearish` on a downward one.

The implementation returns `null` when fewer than `p` values exist, rather than
averaging what it has — a "20-period SMA" computed from 3 points is not a
20-period SMA, and a rule firing on it would be firing on nothing.

## Limitations

- **Lag.** An SMA of period `p` lags the underlying series by roughly `p/2`
  periods. On a fast reversal, the crossover arrives after most of the move.
- **Equal weighting is unrealistic.** A price from 20 minutes ago counts exactly
  as much as the last trade, then vanishes entirely when it leaves the window —
  producing a "drop-off effect" where the average jumps because of what left,
  not what arrived. [EMA](./ema.md) exists largely to fix this.
- **Whipsaws in a range.** In sideways markets the two averages cross repeatedly
  and every cross is a false signal. Crossover rules need either a trend filter
  (e.g. ADX) or a cooldown long enough to absorb the chop; Artemis relies on the
  cooldown.
