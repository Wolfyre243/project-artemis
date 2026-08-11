# Discovery screening

**Implementation:** `server/src/discovery/`, `server/src/universe/` **Writes:**
`ticker` (`origin='discovered'`), `recommendation`, `sector_snapshot`

How Artemis finds stocks nobody put on the watchlist, decides which are worth
tracking, and gets price data for them.

## Why this exists

`PLAN.md` states the objective directly: "ARTEMIS should look for stocks that
are not currently on our watchlist as well." Before this, it could not. The
`WATCHLIST` environment variable _was_ the price universe — the stream, the
quote poller and the bar writer each iterated the same static array — so a
symbol discovered at runtime received no ticks and no bars. Its Redis windows
stayed empty forever, which meant `pct_move`, `rsi`, `sma_cross` and
`volume_ratio` could never fire for it. The only rule that could was
`mention_spike`, which is directionless, so the score pinned at exactly 50 and a
discovered stock was structurally incapable of ever looking interesting.

## The pipeline

```
   ┌── intraday scan (15m, regular session) ──┐
   │   Alpaca movers + most-actives           │
   │                                          │
   ├── daily deep scan (premarket, weekdays) ─┤
   │   FMP sector baselines + movers          │
   │                                          ├──► classify (sector)
   ├── broad-market news scan (5m) ───────────┘         │
   │   mention frequency + keywords                     ▼
   │                                          aggregate per sector
   │                                                    │
   │                                                    ▼
   │                                          filter (§ Gates)
   │                                                    │
   │                                                    ▼
   │                                   admit: ticker + recommendation
   │                                                    │
   │                                                    ▼
   │                                   backfill 1m bars (bulk)
   │                                                    │
   │                                                    ▼
   │                                   evaluate rules → signals → alerts
```

Every gate is a deterministic threshold. No model is consulted anywhere in this
path, which is what keeps discovery consistent with the architectural invariant:
**AI explains, deterministic rules decide.**

## Gates

Evaluated in order. The order only affects the quality of the rejection reason —
a penny stock should be rejected as illiquid, not as unremarkable.

1. **Already tracked** — the symbol is not in `ticker`.
2. **Exchange** — a major US venue. This is the single most effective filter:
   roughly 60% of the US symbol universe is OTC, where a "50% move" is routinely
   two trades and a wide spread.
3. **Price floor** (`DISCOVERY_MIN_PRICE`, default 3) — excludes sub-$3 names
   where the tick size is a meaningful fraction of the price.
4. **Volume floor** (`DISCOVERY_MIN_AVG_VOLUME`, default 500k).
5. **Market-cap floor** (`DISCOVERY_MIN_MARKET_CAP`, default $300M).
6. **Sector-relative move** — see
   [sector-relative-scoring](./sector-relative-scoring.md).
7. **Sector quota** — enforced by the universe allocator, not the filter.

A missing value is never treated as a pass. If a provider did not report a
market cap, the candidate fails the market-cap floor rather than skipping it —
the whole point of the floors is to exclude the illiquid tail, and "we don't
know" is where that tail lives. The one exception is average volume, which the
movers endpoints genuinely never carry; there, today's volume stands in.

### Why the gates are split

Gates 1-3 need no provider lookup; gates 4-6 need a company profile, and a
profile costs one FMP request each — the endpoint takes exactly **one** symbol
per call (a comma-separated list returns an empty array with HTTP 200 rather
than an error), against a ~250/day budget. A 140-symbol movers list therefore
cannot be classified even once per scan, let alone every fifteen minutes.

So the cheap gates run first and the lookup budget is spent only on what
survives them. A representative live scan: 137 screened, 43 past the structural
gates, 15 classified within the per-scan budget, the remaining 28 deferred to a
later scan. Every answer — including "this provider has nothing" — is cached in
Redis for a month, so a symbol is looked up at most once and coverage compounds
across scans rather than restarting each time.

Deferring rather than failing is deliberate: an unclassified candidate is filed
under `unknown` and judged against the whole-scan baseline instead of its
sector's, which is weaker but still real.

## The universe: 50 streamed, 150 polled

Slots are scarce and unequal. Finnhub's free WebSocket caps around 50 symbols
and enforces it by silently dropping the excess, so `STREAM_MAX_SYMBOLS` is a
guard against a failure that reports nothing. Everything beyond it is covered by
Alpaca's bulk snapshot endpoint, where 150 symbols cost about two requests per
cycle instead of 150.

`universe.allocator.ts` assigns tiers, and the policy is the ordering:

1. **Watchlist symbols are pinned to stream** and never demoted. The user asked
   for them by name; that outranks a candidate having a good day.
2. **Candidates rank by sector-relative score**, falling back to raw score, then
   to discovery order.
3. **Each candidate must fit its sector's quota**, counted across stream and
   poll together. This is the whole purpose of the `sector` table: without it, a
   single sector having a violent day takes every slot and Artemis stops being a
   market scanner.
4. Everything else goes dormant.

Ranking is by _distance from neutral_, not by score: a strongly bearish reading
is as much a reason to watch a stock as a bullish one.

## Backfill

On admission, 1-minute history is fetched in bulk and written to Redis and the
`bar` table before any rule runs. RSI(14) alone needs 15 closes; waiting to
accumulate those live would leave a candidate found on a 6% move blind for the
fifteen minutes that move is actually happening.

Backfilled bars are inserted with `onConflictDoNothing`: history is
authoritative for minutes Artemis was not running, but must never overwrite a
bar the bar writer closed from real ticks.

## Alerting

A discovered symbol's signals are written to `signal` unconditionally — durable
truth is never gated, and the decision engine and backtester must see every
trigger. Only the _alert_ is filtered, on
`score >= DISCOVERY_ALERT_SCORE_THRESHOLD` (default 70, i.e. `buy` or better).
Watchlist symbols are unaffected.

The reasoning: the scans evaluate a few hundred candidates rather than five, and
every one of them tripping a rule into the channel would make the channel
useless. Suppressed signals still surface in the five-minute and hourly digests,
so nothing is lost — it just is not a standalone ping.

## Lifecycle

Hourly, `UniverseService`:

- **Demotes** a discovered ticker with no signal in
  `DISCOVERY_CANDIDATE_TTL_HOURS` (default 48) whose score never cleared the
  alert threshold. Without this, `ticker` only ever grows and stale candidates
  squat on slots.
- **Promotes** a candidate holding `DISCOVERY_PROMOTION_SCORE` (default 80) to a
  stream slot.
- **Settles** the `recommendation.status` enum, which existed since Phase 1 with
  nothing ever writing to it.

Watchlist symbols are exempt from every branch.

## Provider roles

| Provider    | Role in discovery                               | Constraint                     |
| ----------- | ----------------------------------------------- | ------------------------------ |
| Alpaca      | movers, most-actives, bulk snapshots, bulk bars | free feed is IEX-only          |
| FMP         | sector classification, market-wide sector drift | ~250 requests/day              |
| Finnhub     | live stream, company + general news             | ~50 socket symbols, 60 req/min |
| Twelve Data | bars fallback                                   | 8 req/min                      |

FMP's budget is a _daily_ quota, which a per-minute token bucket cannot protect
— a slow trickle exhausts the day as surely as a burst. The adapter tracks a
day-scoped counter in Redis (surviving restarts, which is when a budget is most
easily burned) and refuses once it is spent. This is why FMP is used once a day,
one screen per sector, and never on the intraday path.

## Limitations

- **The dispersion sample is biased toward what is already moving.** Sector
  medians are computed from the movers lists, which over-represent active names,
  so the bar is conservative rather than neutral. Only the sector _drift_ term
  is market-wide.
- **No per-sector fundamental sweep.** FMP's `company-screener` is paywalled on
  the free tier (HTTP 402), so nothing actively hunts inside a quiet sector.
  Breadth comes from the drift subtraction instead — a stock moving 3% in a
  sector that moved 0.4% clears the bar while one moving 6% in a sector that
  moved 5% does not — which surfaces quiet-sector candidates, but as a
  consequence rather than a guarantee. The sector quota remains a cap, not a
  floor.
- **Intraday scans are session-gated.** Outside the regular session both sides
  of the sector comparison are thin prints.
- **Ten admissions per scan.** A hard cap, so one wild session cannot flood the
  universe faster than the lifecycle can retire it.
- **Free-tier feeds disagree.** Alpaca's IEX-only volume and last price will not
  match Finnhub's consolidated tape. Every rule fed from this path is relative —
  a ratio, a percent change, a rank — which is what makes that acceptable, but
  absolute figures should not be compared across providers.
- **Discovery is only as good as its classification.** With FMP out of budget,
  candidates fall into the `unknown` sector and compete for its small quota
  rather than their real one.
- **The movers lists skew micro-cap.** On a typical run roughly two-thirds of
  Alpaca's movers fail the $3 price floor outright, and most of the rest fail
  the volume floor because no profile has been fetched for them yet. Zero
  admissions from a scan is the normal case, not a fault — the floors exist
  precisely to reject that population.
