# Forecast grading and calibration

**Implementation:** `server/src/ai/forecast.grade.ts` (pure),
`server/src/ai/forecast.service.ts` (the cron and the query).

## What it answers

"Has the AI been right before, and by enough to trust the next number?"

Every other part of this system reasons about evidence _available now_. This is
the only part that closes the loop against what actually happened, and it is
what makes the word "accuracy" usable at all.

## The claim

Every accepted verdict writes a `forecast` row: a stance, an
`expected_move_percent`, a `horizon_days` from `{1, 5, 20}`, the `base_price` it
was made against, and the full conviction breakdown in `factors`. Its citations
go to `forecast_citation`, so after the fact any call can be traced to the
specific articles the model cited and that survived validation.

Horizons are a closed set on purpose. Twenty forecasts at nineteen different
horizons cannot be scored against each other; twenty at three can.

## The grade

`ForecastService.grade` runs at five past every hour. For each unresolved
forecast whose horizon has elapsed it fetches one quote and writes:

```
realizedPercent = (resolvedPrice - basePrice) / basePrice × 100
flat            = |realizedPercent| < 0.25
directionalHit  = flat ? stance === 'neutral'
                       : stance === 'bullish' ? realizedPercent > 0
                       : stance === 'bearish' ? realizedPercent < 0
                       : false
```

**Direction only.** Grading magnitude needs a tolerance nobody has a principled
value for, and the number calibration consumes is a hit rate — "was the
direction right" is the question that has an answer.

The 0.25% dead band is why a neutral call is falsifiable at all: without it
every price differs from every other price by something, and a bullish call
would score a hit on two basis points of drift that had nothing to do with the
thesis.

`resolutionDue` counts **trading days**, using the same holiday calendar as the
session clock, so a 1-day forecast made on a Friday is due on Monday rather than
being scored against a Saturday quote.

## The feedback

```
calibrationFactor = samples < AI_CALIBRATION_MIN_SAMPLES ? 1.0
                  : clamp(hitRate / 0.5, 0.6, 1.15)
```

A coin flip is 1.0. The clamp is deliberately tighter upward than downward: a
good run should barely move conviction, a bad one should visibly damp it, and
neither should dominate the evidence terms. Below the sample floor the factor is
_exactly_ 1 and the track-record line is omitted from every message — a hit rate
over four forecasts is noise, and printing it would claim an accuracy that has
not been measured.

The reading is cached in memory for an hour; it moves on the scale of days.

## Limitations

- **The 20-day horizon is graded from a live quote, not a daily close.** Only
  `1m` bars are ingested today (`rule.service.ts` hardcodes `'1m'`;
  `bar_interval` declares `5m`/`1d` but nothing writes them). Acceptable for a
  directional hit rate; revisit if a daily-bar writer lands.
- **A missing quote leaves the forecast open** rather than closing it unscored,
  so a delisted symbol can accumulate unresolved rows. They are excluded from
  the hit rate, not counted as misses.
- **Survivorship in the sample.** Only calls that _cleared_ the conviction bar
  are ever recorded, so the hit rate measures the accepted population, not the
  model's accuracy in general. It is the right population to measure — it is the
  one that reaches the reader — but it cannot be read as "how good is the
  model".
- **One base price per forecast, taken from the last 1-minute bar.** A symbol
  with no Redis window yields no forecast row at all; the call is still printed,
  it simply is not graded.
- **Feedback, not learning.** The factor scales conviction; nothing retrains or
  re-prompts. A persistently wrong model gets quieter, not better.
