# Sector-relative scoring

**Implementation:** `server/src/discovery/sector-stats.ts`,
`server/src/discovery/discovery.filter.ts` (`sectorRelativeScore`),
`server/src/signals/scoring.ts` (`sectorWeightFrom`) **Writes:**
`ticker.sector_relative_score`, `sector_snapshot`

## Two different numbers, from two different places

The design turns on a distinction that is easy to collapse and expensive to get
wrong:

|           | **Drift**                                      | **Dispersion**                              |
| --------- | ---------------------------------------------- | ------------------------------------------- |
| Question  | how much did the sector itself move?           | how far did a typical member move?          |
| Statistic | signed average                                 | median of absolute moves                    |
| Source    | FMP `sector-performance-snapshot`, market-wide | this scan's own sample                      |
| Column    | `sector_snapshot.average_percent_change`       | `sector_snapshot.median_abs_percent_change` |
| Used as   | subtracted from the candidate's move           | the denominator                             |

Drift **cannot** be estimated from the scan sample: a movers list
over-represents symbols that are already moving, by construction, so its average
would be wildly overstated. Dispersion **must** come from the scan, because it
has to describe the sector right now rather than at yesterday's close. Averaging
also cancels opposing moves out, so the market-wide average is useless as a
dispersion measure even though it is authoritative as a drift measure.

## Formula

Per sector, daily (market-wide) and per scan (sample):

```
averagePercentChange   = mean(change of every listing in the sector)      // drift
medianAbsPercentChange = median(|percentChange| of every scanned symbol)  // dispersion
medianRelativeVolume   = median(relativeVolume of every scanned symbol)
```

Per candidate:

```
excessMove          = |percentChange - averagePercentChange|
ratio               = excessMove / medianAbsPercentChange
sectorRelativeScore = 50 + 50 * tanh((ratio - 1) / 2)
```

Subtracting drift is what removes sector beta. A stock up 6% on a day its sector
rose 5% has moved 1% of its own accord and is not interesting; a stock flat on a
day its sector fell 6% has moved 6% of its own accord and very much is. Judging
either on the raw percentage gets it backwards.

When drift is unknown, the raw absolute move is used rather than assuming zero.

Per score, as a weight on price-derived rules:

```
sectorWeight = clamp(symbolAbsMove / sectorMedianAbsMove, 0.5, 2.0)
```

## Intuition

A 4% move is extraordinary in utilities and unremarkable in biotech. A scanner
that ranks candidates on the raw percentage is therefore not ranking interesting
stocks — it is ranking volatile industries, and it will fill every slot with
whichever sector is naturally the noisiest. Dividing by the sector's own median
removes that bias and asks the question that actually matters: is this stock
doing something unusual _for what it is_?

The same logic applies once a symbol is being scored. `pct_move`, `rsi`,
`sma_cross`, `volume_ratio` and `relative_volume` all measure price action, so
they are weighted by how far the symbol moved relative to its sector. News rules
are not: a headline count means the same thing in utilities as in biotech.

`sectorRelativeScore` is deliberately mapped onto the same 0-100 scale as
`ticker.score`, with 50 meaning "exactly the sector median", so the two can be
ranked together by the universe allocator.

## Why the median

The mean is unusable here. One symbol up 300% on a buyout rumour would drag a
sector's mean far enough that every other move in that sector looks calm — on
precisely the day the scanner most needs to work. The median is unmoved by it.

## Why tanh, and why the clamp

`tanh` saturates without clipping: a symbol at ten times its sector median still
ranks above one at five times, instead of both pinning to 100 and becoming
unorderable.

The scoring weight is clamped to `[0.5, 2.0]` on both ends, and both ends
matter:

- Without a **floor**, a symbol in a genuinely violent sector would have real
  moves scored to nearly nothing.
- Without a **ceiling**, a near-zero sector median sends the multiplier toward
  infinity, and every utility that twitched reads as a screaming buy.

## Parameters used

| Setting                                | Default | Meaning                                               |
| -------------------------------------- | ------- | ----------------------------------------------------- |
| `DISCOVERY_SECTOR_RELATIVE_MULTIPLIER` | 2.0     | multiples of the sector median a candidate must clear |
| `DISCOVERY_ABSOLUTE_MOVE_THRESHOLD`    | 5.0     | fallback percentage when there is no usable median    |
| `SECTOR_MIN_SAMPLE_SIZE`               | 5       | symbols required before a median is trusted           |

## Limitations

- **The dispersion sample is the scan, not the sector.** Medians are computed
  from whatever the movers lists returned, which over-represents symbols that
  are already moving — so the median absolute move is higher than the sector's
  true median and the bar is correspondingly conservative. Only the drift term
  is market-wide. A proper fix needs a per-sector screen, which is paywalled on
  the current FMP tier (`company-screener` returns HTTP 402).
- **Drift is daily, not intraday.** `sector-performance-snapshot` describes a
  completed session, so during the day the drift being subtracted is the
  previous close's. It refreshes premarket.
- **A sector's median can be stale.** Scoring reads the most recent
  `sector_snapshot`, which on a quiet overnight can be hours old.
- **`unknown` is a sector.** Symbols whose classification could not be resolved
  are pooled together and compared against each other, which is not meaningful —
  it is only a fair way to bound how many unclassified symbols can take slots.
  Its quota is deliberately small.
- **Sector is a coarse bucket.** GICS puts a pre-revenue biotech and a large
  pharmaceutical company in the same sector, and their normal daily ranges are
  nothing alike. Industry-level medians would be sharper but the per-industry
  samples would rarely reach `SECTOR_MIN_SAMPLE_SIZE`.
- **Providers disagree on sector names.** Everything is forced through the alias
  table in `sector.service.ts` and anything unrecognised becomes `unknown` — a
  provider inventing a new sector name degrades classification rather than
  silently creating an unquota'd bucket.
