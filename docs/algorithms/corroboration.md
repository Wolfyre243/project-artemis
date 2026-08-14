# Corroboration

**Implementation:** `server/src/ai/corroboration.ts` (pure),
`server/src/ai/corroboration.service.ts` (the query).

## What it answers

"How many independent sources actually support this claim about this symbol?"

Not "how many articles mention it", which is the number the system had before
and the number that misleads. Four wires carrying one press release are four
`news` rows, four Redis mentions and four model readings — and one piece of
evidence. A gate built on the article count can be cleared by a single company
announcement being picked up widely, which is the most common thing that happens
in a news feed and the least informative.

## The formula

For a symbol, over `AI_CORROBORATION_WINDOW_HOURS` (default 48):

1. Load every `article_intel_symbol` row for the symbol, joined back through
   `article_intel` to `news` and `source`.
2. Drop `role = 'peer'` rows. A read-through mention of a supplier is the same
   opinion once removed, not a second source's.
3. Group the rest by `news.headline_fingerprint`, falling back to the row id
   when the fingerprint is null. Each group is one **cluster**.
4. Each cluster casts one vote, taken from its highest-confidence reading —
   `max`, not `mean`, so a hedged rewrite cannot dilute the original.

```
independentSources = number of clusters
agreeing           = clusters whose vote matches the stance under test
contradicting      = clusters voting the opposite way (neutral votes abstain)
agreementRatio     = agreeing / (agreeing + contradicting), null when neither
freshestAgeHours   = age of the newest cluster
```

`distinctPublishers` is also reported but is **never** the gate. It is what a
reader sees in the message footer; it is not a measure of independence, because
syndication inflates it by construction.

## Why fingerprints and not fuzzy matching

`headlineFingerprint` (`server/src/news/headline-fingerprint.ts`) is a SHA-1 of
the headline after stripping wire prefixes ("UPDATE 2-", "EXCLUSIVE:"), a
publisher prefix, punctuation and casing. Exact match after normalisation, not
edit distance: near-duplicate detection would have to compare each headline
against every other headline in the window, and the exact case is the one that
actually distorts the count.

The cost of that choice is a rewritten headline that survives normalisation
counting as a second source. That errs toward _under_-counting corroboration
relative to reality only when a genuinely separate story happens to share a
normalised headline, which is rare; the common error is the other direction and
is bounded by how differently a wire chooses to phrase a rewrite.

## Limitations

- **It sees only what the AI has read.** The source table is
  `article_intel_symbol`, so corroboration is empty when `AI_ENABLED=false` and
  thin for the first days after it is switched on. That is deliberate — it is
  the table without a foreign key to `ticker`, and therefore the only one that
  holds untracked candidates at all. `ticker_news` cannot be used: it links only
  symbols already in `ticker` and is never backfilled after a promotion, so for
  exactly the candidates this is asked about, it is empty.
- **Rows written before the fingerprint column existed** cluster as singletons
  and so slightly overstate independence. Run
  `pnpm --filter server news:fingerprint` once after the migration.
- **Three publishers running the same analyst note** are three clusters if they
  wrote their own headlines. Independence of _phrasing_ is being used as a proxy
  for independence of _reporting_, and it is an imperfect one.
- **It measures agreement, not correctness.** Three sources agreeing on a wrong
  reading corroborates a wrong reading. That is what the forecast grading in
  [`forecast-calibration.md`](./forecast-calibration.md) exists to catch.
