# Theme momentum

**Implementation:** `server/src/ai/theme-momentum.ts` **Feeds:**
`theme_snapshot.momentum_z_score`, and the emerging-theme Telegram note

## Formula

```
# Themes are named by the model and slugged deterministically, so two
# phrasings of one idea collapse to one row before any counting happens.
slug(label) = lowercase, non-alphanumeric -> '-', trimmed, capped at 64

# Two disjoint windows over the mentions of one theme.
recent   = { m : m.readAt >= now - recentHours   }
historic = { m : now - baselineHours <= m.readAt < now - recentHours }

# The baseline is one count per hour across its whole range, zeros included.
buckets[i]  = |{ m in historic : floor((m.readAt - baselineFrom) / 1h) == i }|
              for i in 0 .. (baselineHours - recentHours)

# Both sides of the comparison are a rate, not a total.
recentRate  = |recent| / recentHours

momentumZScore = zScore(recentRate, buckets)     # null if |buckets| < minimumBuckets
                                                 # null if stdDev(buckets) == 0

articleCount    = |recent|
distinctSymbols = |{ m.symbol : m in recent, m.symbol != null }|
meanSentiment   = mean({ m.sentiment : m in recent })   # null when recent is empty
sampleSize      = |historic|

emerging(theme) =
      momentumZScore != null
  and momentumZScore  >= AI_THEME_MOMENTUM_Z
  and distinctSymbols >= AI_THEME_MIN_SYMBOLS
```

## Intuition

Sectors are fixed; narratives are not. "Data-centre buildout" cuts across
technology, industrials and utilities, and by the time it is visible as a sector
rotation it is no longer early. The article-intelligence pass already labels
every article it reads with the narrative it belongs to, so the labels exist —
the question is which of them the market has _started_ talking about.

Rate is the measurement, not level. Three articles an hour about data centres
means nothing if that is the usual rate and a great deal if the usual rate is
zero, so each theme is compared against its own history rather than against
other themes. That comparison is a z-score over hourly article counts, reusing
the same indicator the `mention_spike` rule uses — see [z-score](./z-score.md).

Two details in the arithmetic do most of the work. The baseline **excludes** the
recent window: including the value being tested inside its own reference
distribution drags the mean toward the spike and understates it. And the
baseline **includes its empty hours**: a theme mentioned in three of the last
168 hours has a baseline rate near zero, and dropping the silent hours would
compare a spike against the previous spikes and conclude nothing unusual was
happening.

`distinctSymbols` is the second gate and it is not a refinement. One company
generating twenty articles about itself produces a perfect coverage-rate
breakout for a "theme" that is just that company having a week. Requiring
several distinct symbols is what separates a narrative from a news cycle.

The whole calculation is deterministic and free — no model is called anywhere in
`theme-momentum.ts`. A model is asked only to _describe_ a theme this function
has already flagged, which is what makes running it every thirty minutes
affordable: the recurring cost tracks the number of genuine breakouts rather
than the size of the news feed.

## Parameters used

| Parameter              | Default        | Why                                                                                                                                            |
| ---------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `baselineHours`        | `168` (7 days) | Long enough that one busy afternoon does not become the baseline; short enough that last quarter's narrative does not suppress this quarter's. |
| `recentHours`          | `24`           | The window being judged.                                                                                                                       |
| `minimumBuckets`       | `24`           | Below one full day of buckets the standard deviation measures the sample, not the process.                                                     |
| `AI_THEME_MOMENTUM_Z`  | `2.0`          | Inclusive. Matches the conventional two-sigma bar the discovery filter also uses.                                                              |
| `AI_THEME_MIN_SYMBOLS` | `3`            | A theme naming one symbol is a company, not a trend.                                                                                           |

A flagged theme is announced at most once per day, claimed with the same
`SET NX EX` one-command pattern as the cooldown gate (`cooldown:theme:{slug}`).
Coverage rates stay elevated for hours after a breakout, and re-announcing the
same narrative every half hour would both cost money and train the reader to
ignore the channel.

## Limitations

- **The theme vocabulary is the model's, and it drifts.** Slugging collapses
  spelling variants, but a model that says "AI capex" in June and "hyperscaler
  capex" in September splits one narrative into two rows with two baselines, and
  both look newer than they are. Nothing currently merges near-identical slugs.
- **A new theme is unmeasurable, by construction.** Its baseline is empty, the
  standard deviation is zero, and `momentumZScore` is correctly `null` — so the
  genuinely novel narrative, which is the most valuable one, is exactly the one
  this cannot flag. It becomes measurable only after a week of history.
- **Coverage rate is not information rate.** A scheduled event — an industry
  conference, an earnings season, a policy deadline — reliably lifts the rate
  without anything new having happened. The prompt asks the model to say when
  the headlines do not cohere, which is a mitigation and not a fix.
- **Breadth is capped by what the reader could name.** `distinctSymbols` counts
  only symbols that survived validation against the ticker universe, so a theme
  carried by private companies, foreign listings or unnamed suppliers reads as
  narrower than it is and may never clear the symbol gate.
- **Sentiment is averaged across articles, not weighted.** A theme with two
  strongly positive articles and eighteen neutral ones reports a mildly positive
  mean, which understates it. Weighting by `strength` or `novelty` would help
  and is not done.
- **A zero-length window yields nothing rather than an error.** With
  `recentHours` at or below zero the rate is defined as 0 and every theme reads
  as quiet, which is the safe direction but is silent about the
  misconfiguration.
