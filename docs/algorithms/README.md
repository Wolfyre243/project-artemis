# Algorithm notes

One document per indicator the rule engine draws on: the formula, the intuition
behind it, the parameters Artemis uses, and — most importantly — the known
limitations, so a rule built on it is not treated as more authoritative than it
is.

These exist because of the learning objective in [`../PLAN.md`](../PLAN.md) §6:
the indicators should read as a reference, not as a black box.

Every indicator is a pure function in `server/src/rules/indicators/`, with a
matching case in `server/src/rules/indicators/indicators.spec.ts`.

The last five entries are the Phase 2 AI layer's deterministic halves. They live
in `server/src/ai/` rather than `indicators/` because they are not rule inputs,
but they follow the same discipline: pure functions, colocated specs, and the
same null contract described below.

That grouping is the layer's organising idea and worth stating plainly: the
model reads and argues, and everything that _decides_ — how many independent
sources there are, whether they agree, whether a citation is real, whether a
past call was right — is arithmetic over data the model does not control.

| Indicator                                               | Rule types it feeds                    |
| ------------------------------------------------------- | -------------------------------------- |
| [pct-move](./pct-move.md)                               | `pct_move`                             |
| [volume-ratio](./volume-ratio.md)                       | `volume_ratio`                         |
| [relative-volume](./relative-volume.md)                 | `relative_volume`                      |
| [rsi](./rsi.md)                                         | `rsi`                                  |
| [sma](./sma.md), [ema](./ema.md)                        | `sma_cross`                            |
| [headline-spike](./headline-spike.md)                   | `headline_spike`, `news_sentiment`     |
| [z-score](./z-score.md)                                 | `mention_spike`, future scoring        |
| [scoring](./scoring.md)                                 | `ticker.score` / `ticker.buy_rating`   |
| [sector-relative-scoring](./sector-relative-scoring.md) | `ticker.sector_relative_score`, quotas |
| [symbol-extraction](./symbol-extraction.md)             | broad-market buy recommendations       |
| [discovery-screening](./discovery-screening.md)         | which symbols get ingested at all      |
| [article-intel](./article-intel.md)                     | `ai_conviction`, AI-admitted tickers   |
| [theme-momentum](./theme-momentum.md)                   | `theme_snapshot`, emerging-theme notes |
| [corroboration](./corroboration.md)                     | how many sources actually agree        |
| [conviction](./conviction.md)                           | the 0.80 gate on every AI judgment     |
| [forecast-calibration](./forecast-calibration.md)       | `forecast`, the calibration factor     |

## A note on nulls

Every indicator returns `null` rather than a number when its inputs cannot
support an honest answer: too little history, a zero denominator, a flat sample
with no scale. Rules treat `null` as "no opinion" and do not fire. This is
deliberate — the expensive failure mode for an alerting system is not a missed
signal, it is a confident signal computed from nothing.
