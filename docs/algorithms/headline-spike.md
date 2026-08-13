# Headline spike and news sentiment

**Implementation:** `server/src/rules/indicators/headline-spike.ts` **Rule
types:** `headline_spike`, `news_sentiment`

## Formula

```
countWithin(timestamps, windowMs, now) = |{ t : now - windowMs <= t <= now }|
averageSentiment(scores)               = mean(scores that are not null)
```

## Intuition

Ordinary tickers generate a headline every few hours. When five arrive in
fifteen minutes, something happened — an earnings release, a guidance change, an
acquisition rumour, a halt. The _rate_ of coverage is a usable proxy for
"unusual information arrival" long before anyone has read the articles.

Sentiment then gives the sign: a burst of coverage is not directional on its
own, but a burst of coverage that skews negative usually is.

Both are cheap, deterministic and — critically — do not involve a language
model. Per [`../PLAN.md`](../PLAN.md) §5, the provider's bundled sentiment score
is used directly as a rule input. AI enters only at the digest stage, well after
the decision to alert has been made.

## Parameters used

Seeded rule `Headline cluster`: `windowMinutes: 15`, `headlineThreshold: 5`.
Fires when the count within the window reaches the threshold. `news_sentiment`
rules add `sentimentThreshold` and read `averageSentiment` over the same window,
firing `bearish` below the negative threshold and `bullish` above the positive
one.

Counts come from the Redis news window (`win:{symbol}:news`), which is trimmed
to the longest configured lookback.

## Limitations

- **Syndication inflates counts.** One wire story republished by eight outlets
  looks like eight headlines. Deduplication is by provider article id, which
  does not catch this. A normalised-headline fingerprint now exists
  (`server/src/ai/article-intel.filter.ts`) but it gates only what the AI layer
  reads — the headline _count_ this rule fires on is still per article id, so
  the inflation remains.
- **Scheduled events masquerade as surprises.** Earnings days reliably produce
  headline clusters that carry no new information beyond "it is earnings day".
- **Sentiment coverage is patchy.** Finnhub's free news endpoints ship no
  per-article sentiment, so `sentimentScore` is usually `null` and
  `averageSentiment` returns `null` — `news_sentiment` rules then correctly
  decline to fire rather than assuming neutrality.
- **A missing score is not a neutral score.** Averaging `null` as 0 would drag
  every average toward neutral and suppress real signals; the implementation
  excludes them from the mean instead.
- **Publication timestamps are unreliable** across providers — some report first
  publication, some last update. Window edges are therefore fuzzy by a minute or
  two.
