# Symbol extraction

**Implementation:** `server/src/news/symbol-extractor.ts`,
`server/src/news/ticker-universe.ts` **Feeds:** the broad-market buy
recommendation scan

## What it does

Given a headline and summary, decide which US equities the article is about.
Three matchers, in decreasing order of confidence:

1. **Cashtag** — `$AAPL`. An explicit statement of intent; accepted whenever the
   universe knows the symbol.
2. **Bare ticker** — `NVDA`. Accepted only when the universe confirms it and it
   is not a stopword.
3. **Company name** — "Home Depot". Matched against normalized names, with word
   boundaries, longest name first.

The universe itself comes from `TICKER_UNIVERSE_PATH`, regenerated with
`pnpm --filter server universe:refresh` (about 28,000 US symbols from Finnhub).
Without the file the extractor degrades to cashtags only, which is safe: a bare
uppercase match with nothing to validate against turns every acronym in a
headline into a buy candidate.

## Why precision is favoured over recall

A missed mention costs one data point in a rolling count. A false mention
invents a buy candidate for a company nobody discussed. Every design choice
below trades recall away to avoid the second failure.

**Stopwords.** Every entry in the stopword list is a genuine listed symbol —
`ALL`, `IT`, `US`, `AI`, `GDP`, `CEO`. That is precisely why the list is needed.

**Single-word company names must be ≥5 characters and not ordinary English.**
Observed on live Finnhub data: `HERE GROUP LTD` normalises to "here" and matched
_"Here are the 2 big things we're watching"_ 42 times in 400 headlines.
`NEXT PLC` matched "US House next". `POPULAR INC` matched "1 Popular
Cryptocurrency".

**Name matching is restricted to major-exchange listings** (Nasdaq, NYSE, NYSE
American, Arca, Cboe, IEX). The OTC tier is full of shells with generic names —
`DEFENCE HOLDINGS PLC`, `SEMICONDUCTOR HOLDINGS INC` — which matched any article
mentioning defence or semiconductors. They remain matchable by ticker or
cashtag, just not by name.

On the same 400-headline sample these two rules cut distinct matched symbols
from 105 to 83, removing essentially all of the false positives while keeping
every genuine match (NVDA, TSLA, MSFT, AVGO, AMD, HD, ORCL, …).

## Limitations

- **Proper-noun collisions remain.** "Graham Corp" (`GHM`) still matches a
  headline about Senator Graham. Single-word company names that are also
  surnames or place names are not distinguishable without entity recognition.
- **No disambiguation by context.** An article about Apple the company and one
  about apple orchards are treated alike if the name matches.
- **Title case defeats capitalisation heuristics**, which is why none are used —
  in a headline, every significant word is capitalised anyway.
- **The universe goes stale.** Newly listed symbols are missed until the refresh
  script runs again.
- **Downstream gates are the real safety net.** A false mention has to clear the
  mention threshold, the keyword filter and (optionally) the price-surge check
  before it becomes a recommendation, so single stray matches are harmless.
