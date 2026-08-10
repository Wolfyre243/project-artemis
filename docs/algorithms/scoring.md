# Ticker score

**Implementation:** `server/src/signals/scoring.ts` **Consumed by:**
`ticker.score`, `ticker.buy_rating`

## Formula

Over every signal for a ticker in the last 24 hours:

```
sign(direction)  = +1 bullish, -1 bearish, 0 neutral
decay(age)       = 0.5 ^ (age / 6h)
raw              = Σ weight(ruleType) * sign(direction) * decay(age)
score            = 50 + 50 * tanh(raw / 3)
```

Weights:

| Rule type        | Weight |
| ---------------- | ------ |
| `pct_move`       | 1.0    |
| `rsi`            | 0.8    |
| `sma_cross`      | 0.8    |
| `news_sentiment` | 0.6    |
| `volume_ratio`   | 0.5    |
| `headline_spike` | 0.4    |
| `mention_spike`  | 0.3    |

Buckets, stored as `ticker.buy_rating`:

| Score   | Rating        |
| ------- | ------------- |
| < 20    | `strong_sell` |
| 20 – 40 | `sell`        |
| 40 – 60 | `hold`        |
| 60 – 80 | `buy`         |
| > 80    | `strong_buy`  |

## Intuition

Three ideas, each chosen for explainability over sophistication:

1. **Weight by evidence quality.** Price-derived rules measure what the market
   actually did; news-flow rules measure what was written about it. The former
   carries more weight.
2. **Decay by age.** A signal from ten minutes ago says more about the current
   state than one from this morning. A six-hour half-life means roughly one
   trading session of memory.
3. **Squash, do not clamp.** `tanh` compresses the tails: the first bullish
   signal moves the score a lot, the tenth moves it a little, and the result can
   never leave `[0, 100]`. A hard clamp would make the top of the range flat and
   throw away the difference between "strong" and "overwhelming".

Recomputation happens after every signal insert and reads **only** structured
`signal` rows joined to `rule`. It never reads the `event` table or any
AI-generated text — that separation is the whole point of "AI explains,
deterministic rules decide" (`../PLAN.md` §4.5).

## Limitations

- **The weights are guesses.** Nothing here is fitted to outcomes. They encode a
  plausible ordering, not a measured one. Phase 3 replaces this with a model
  trained against realised returns.
- **Signals are not independent.** A single event usually trips `pct_move`,
  `volume_ratio` and `headline_spike` at once, and the sum treats those as three
  pieces of evidence rather than one. The effect is systematic over-confidence
  on exactly the events that matter most.
- **Cooldowns shape the score.** A rule with a short cooldown contributes more
  rows than one with a long cooldown, so cooldown tuning silently reweights the
  model.
- **`neutral` contributes nothing.** `volume_ratio` fires neutral by design, so
  a pure volume anomaly never moves the score — it only shows up in alerts.
- **No confidence interval.** The score is a point estimate with no notion of
  how much evidence it rests on; a score of 70 from one signal looks identical
  to a score of 70 from twenty. The `certainty %` in `../PLAN.md` §3 is Phase 3
  work.
