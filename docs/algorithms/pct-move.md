# Percentage move

**Implementation:** `server/src/rules/indicators/pct-move.ts` **Rule type:**
`pct_move`

## Formula

```
percentChange(from, to) = ((to - from) / from) * 100
```

Over a window, `from` is the oldest price in the window and `to` the newest.

## Intuition

The most direct statement of "something is happening": price has travelled a
long way in a short time. Traders watch it because a large move over minutes
usually means information has arrived — an earnings leak, a headline, a large
order — and the move often continues briefly before mean-reverting.

Normalising by the starting price is what makes it comparable across tickers: a
$3 move means something very different on a $10 stock than on a $500 one.

## Parameters used

Seeded rule `5min pct move`: `windowMinutes: 5`, `thresholdPercent: 3.0`. The
rule fires when `|percentMove| >= thresholdPercent`, and the direction is
`bullish` above zero, `bearish` below.

## Limitations

- **Endpoint-only.** The indicator sees the first and last price in the window
  and nothing between them. A stock that drops 5% and recovers reads as 0%. This
  is intentional (it is a _move_, not a _range_), but it means a violent,
  round-tripping session can produce no signal at all.
- **Sensitive to the window edge.** A single stale or erroneous print at the
  start of the window shifts the entire result. The Redis window trims by
  timestamp, so a gap in the feed silently widens the effective window.
- **No volume context.** A 3% move on 200 shares is noise. Pair it with
  [volume-ratio](./volume-ratio.md) before treating it as meaningful.
- **Wide spreads outside the regular session** make percentage moves look
  dramatic on almost no real activity. This is why the price path is gated on
  the regular session by default (`EVALUATE_OUTSIDE_REGULAR_SESSION`).
