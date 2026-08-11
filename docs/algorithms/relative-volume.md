# Relative volume (RVOL)

**Implementation:** `server/src/rules/indicators/relative-volume.ts` **Rule
type:** `relative_volume`

## Formula

```
windows        = bar volumes summed into fixed-width, clock-aligned buckets
baseline       = median(volume of every window except the current one)
relativeVolume = currentWindowVolume / baseline
```

## Intuition

RVOL asks "is this session unusual for this stock?" — the standard first
question a day trader asks about a name they have never traded. A reading of 3.0
means three times as many shares are changing hands as in a typical window of
the same length, which is what separates a real move from a drift on no
participation.

This matters most for discovered symbols. A candidate admitted because it
appeared on a movers list has, by construction, moved; whether anyone was behind
that move is a separate question, and this is the rule that answers it.

## Why not just use `volume_ratio`?

The two look similar and are deliberately different:

|            | `volume_ratio`                                                                       | `relative_volume`                                          |
| ---------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Baseline   | mean of the buckets **immediately before**                                           | median of **every comparable window** in the bar history   |
| Question   | "did volume just jump?"                                                              | "is this session heavy?"                                   |
| Source     | the Redis trade window                                                               | 1-minute bar history                                       |
| Blind spot | a stock heavy since the open looks normal — every bucket resembles the one before it | a stock that only just spiked has too few windows to judge |

A gap-and-go, where a stock opens heavy and stays heavy, is the clearest case:
its `volume_ratio` is unremarkable while its RVOL stays high all session. The
honest reading is the second one, so a discovery scanner needs both.

The median rather than the mean is the other difference, and it does real work:
one earlier spike in the day would drag a mean baseline far enough to hide every
subsequent one — and the days with spikes are exactly the days this has to work.

## Parameters used

Seeded rule `Relative volume (RVOL)`: `windowMinutes: 15`, `minimumSamples: 6`,
`rvolThreshold: 3.0`, `cooldownSeconds: 900`.

`minimumSamples` is the number of prior windows required before a reading is
trusted at all. At 15-minute windows that is 90 minutes of history plus the
current window — comfortably inside the 240 bars (`STATE_BAR_HISTORY_LIMIT`)
Redis holds, including for a candidate whose history was backfilled at
admission.

The rule is session-gated (`requiresRegularSession: true`): pre-market volume is
thin enough that the ratio is mostly an artefact of who happened to trade.

## Limitations

- **The baseline is intraday, not multi-day.** The textbook RVOL compares 10:05
  today with 10:05 across the last N days. Artemis compares against other
  windows in the same session, because the rule engine reads Redis and the Redis
  bar window is bounded by count rather than reaching back days. The practical
  effect is the same one `volume_ratio` has: the open and the close carry
  structurally higher volume, so a window covering 09:30 will read high for
  reasons that have nothing to do with the stock. Fixing this properly means
  reading the `bar` table rather than Redis, which would put Postgres on the
  evaluation path.
- **It says "unusual", not "up".** Direction is `neutral` on purpose. Heavy
  volume accompanies capitulation as readily as accumulation, and inferring a
  direction from volume alone would be inventing information.
- **Early in a session there is nothing to compare against.** Below
  `minimumSamples` prior windows the indicator returns `null` rather than
  judging a stock on two data points.
- **A zero or entirely flat baseline returns `null`.** An illiquid symbol with
  no volume in its history would otherwise divide by zero and report an infinite
  spike.
- **Free-tier feeds sample the tape.** Alpaca's free feed is IEX-only, so
  absolute volume is a fraction of the consolidated tape. A ratio is largely
  robust to this — both numerator and denominator come from the same feed —
  which is why the rule uses one, but a symbol whose volume is unusually
  concentrated off-IEX will still read low.
