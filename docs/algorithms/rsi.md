# Relative Strength Index (RSI)

**Implementation:** `server/src/rules/indicators/rsi.ts` **Rule type:** `rsi`

## Formula

Given closes `c[0..n]` (oldest first) and a period `p` (conventionally 14):

```
change[i]  = c[i] - c[i-1]
gain[i]    = max(change[i], 0)
loss[i]    = max(-change[i], 0)

# Seed, over the first p changes:
avgGain    = mean(gain[1..p])
avgLoss    = mean(loss[1..p])

# Wilder smoothing, for every change after that:
avgGain    = (avgGain * (p - 1) + gain[i]) / p
avgLoss    = (avgLoss * (p - 1) + loss[i]) / p

RS         = avgGain / avgLoss
RSI        = 100 - 100 / (1 + RS)
```

RSI is bounded to `[0, 100]`.

## Intuition

RSI asks: _of all the movement over the last `p` periods, what fraction was
upward?_ If every period rose, `avgLoss` is 0, `RS` is infinite and RSI pins
at 100. If gains and losses balance, RSI sits at 50.

Wilder's smoothing (rather than a plain moving average) means older changes
never fully leave the calculation — they decay with weight `(1 - 1/p)` per
period. This is why RSI is _path dependent_: two windows with identical start
and end prices can produce very different RSI values depending on how they got
there.

The classic reading treats RSI > 70 as overbought and RSI < 30 as oversold, i.e.
a mean-reversion signal.

## Parameters used

Seeded rule `RSI extreme`: `period: 14`, `oversoldThreshold: 30`,
`overboughtThreshold: 70`, cooldown 600s. Direction is `bearish` when overbought
and `bullish` when oversold — the _reversion_ is the expectation, not the
continuation.

The implementation needs `period + 1` closes and returns `null` below that.

## Limitations

- **Useless in a strong trend.** In a sustained rally RSI parks above 70 for
  weeks. Acting on "overbought" there is the single most common way this
  indicator loses money. Treat extremes as context, not instruction.
- **Timeframe-dependent.** RSI(14) on 1-minute bars measures 14 minutes of
  noise; the same formula on daily bars measures three weeks of trend. The rule
  must know which series it was fed.
- **Flat series.** With no movement at all, both averages are 0 and `RS` is
  `0/0`. The implementation returns 50 (perfectly balanced) rather than `NaN`.
- **The published example disagrees with the computation.** Wilder's book prints
  70.53 for the reference series in the spec; computed at full precision the
  value is 70.46. The book rounds intermediate averages to two decimals. Every
  modern library (TA-Lib included) reports 70.46, and so does Artemis.
