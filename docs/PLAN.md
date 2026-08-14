# PLAN.md — Project Artemis

Project requirements, architecture rationale, and roadmap.

Objective: ARTEMIS's primary goal is to ingest and parse live data (including
but not restricted to: price data, news articles, market sentiment, etc), to
evaluate and determine an analytical score (0-100) for a stock, rating it from
`Strong Sell` to `Strong Buy`, and a sophisticated reason why it thinks so.
ARTEMIS should look for stocks that are not currently on our watchlist as well.

---

## 1. Project Overview

ARTEMIS ingests real-time and polled market data (prices, volume, news) from
various sources like Finnhub, FMP, Alpaca, etc. and evaluates deterministic
rules against that data. It then sends Telegram alerts when something notable
happens (price spikes, volume anomalies, headline clusters). <br/> It is built
as a pnpm monorepo (TypeScript/Node.js) with a NestJS-based `server` package and
a `client` dashboard package (to be implemented in the future), using Drizzle
ORM over a containerized PostgreSQL instance for durable storage and BullMQ +
containerized Redis for live state and async job dispatch — the entire stack,
including the databases, runs via a single root `docker-compose.yml`. <br/>
Telegram alerts are sent from `server` itself via NestJS's Telegraf integration,
with no separate bot process. Future phases add an isolated LangChain-based AI
summarization layer (RAG over past events, natural-language digests with a
confidence %) and a technical-analysis scoring system (RSI and related
indicators) to rate how bullish/bearish a stock currently looks.

---

## 2. Core Tech Stack

| Concern                     | Choice                                                                  | Notes                                                                              |
| --------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Language / runtime          | TypeScript                                                              |                                                                                    |
| Database                    | PostgreSQL via Drizzle ORM, running as a container in the compose stack | Durable storage: historical bars, news, signals, orders                            |
| Cache / live state          | Redis, running as a container in the compose stack                      | Latest ticks, rolling windows, dedup keys, cooldown keys                           |
| Job scheduling / queues     | BullMQ (on Redis)                                                       | Async dispatch for alerts and AI digests; also usable for cron-style polling jobs  |
| AI orchestration (future)   | LangChain                                                               | RAG pipeline, prompt orchestration, model swapping                                 |
| Application framework       | NestJS (`server`)                                                       | Confirmed — `server` is a NestJS app; also gives us `nestjs-telegraf` for Telegram |
| Alerting                    | Telegram (bot API, via `nestjs-telegraf` inside `server`)               | Primary notification channel for this build; no separate bot process               |
| Package manager             | pnpm (workspaces)                                                       | Monorepo across `server`, `client`, `packages/shared`                              |
| Containerization            | Docker + Docker Compose                                                 | Full stack — app services and databases — runs via root `docker-compose.yml`       |
| Type safety across services | Zod schemas in `packages/shared`                                        | Single source of truth for DTOs shared between `server` and `client`               |

---

## 3. Goals by Phase

### Phase 1 — Core Alerting Pipeline

- Data ingestion: prices, volumes, fundamentals, analyst estimates, alternative
  data (news, social media, satellite, credit-card spend, order-book data).
- Store live state in Redis; durable history (bars, news, signals) in Postgres
  via Drizzle.
- Deterministic rule engine computing: % move over N minutes, volume vs. rolling
  average, RSI/moving averages, headline-count spikes, etc. Transform raw data
  into predictive metrics for consumption.
- Cooldown/dedup gate so a sustained condition doesn't spam repeat alerts.
- Telegram notifications for templated, rule-triggered alerts.
- Broad-market news scanning: poll general/broad news from all enabled
  market-data adapters, extract US-equity mentions outside the watchlist, and
  generate buy recommendations when mention frequency, positive keywords, and
  (optionally) a same-day price surge align.
- A 5-minute digest cron sends a Telegram summary of recent signals, buy
  recommendations, and the top headlines of the window (linked to their source)
  so the channel stays active even when no individual alert fires.
- An hourly digest summarises what price actually did over the hour — open,
  close, range, volume and percent change per ticker, ranked by absolute move —
  alongside the notable headlines and their source URLs. It sends even when no
  rule fired, because "nothing tripped a threshold" is itself worth knowing once
  an hour.
- Every triggered rule writes a durable row to a `signal` table — this is the
  single source of truth for anything downstream (decision engine, backtesting),
  regardless of whether it came from the WebSocket path or the news-poll path.
- Store recommended stocks inside the `ticker` table, constantly updating it's
  `buyRating`, `score`, etc. after evaluation, if applicable.

### Phase 2 — AI Summarization (RAG) and article intelligence

- Isolated AI module, invoked only by: (a) the rule engine when a threshold
  trips a rule tagged `ai`, (b) a scheduled cron job for periodic digests, or
  (c) the news poller handing off the articles it has just persisted.
- Signal generation: Statistical models or ML that output a score (e.g. expected
  next-period return, probability of outperformance, z-score).
- On a triggering event: build a plain-text description of the event (price
  context + recent headlines), embed it, and query a vector store for the top-k
  most similar past events for that ticker.
- Feed the current event + retrieved past events into an LLM prompt to produce a
  natural-language digest, sent to Telegram as a richer alert.
- Write the new event + embedding back to the vector store after processing, so
  future queries benefit from it ("the system gets smarter over time").
- Fall back to the plain templated alert if the embedding or LLM call fails or
  times out — never drop the alert silently.
- Concurrency-limit the AI digest queue so a market-wide move across many
  tickers doesn't spike LLM cost or hit rate limits.
- **Article intelligence.** A batched LLM reading pass over ingested news that
  extracts, per article, the tickers it concerns, the catalyst type, the sector
  and the narrative theme. This is the half the deterministic path cannot do: it
  matches strings, so an article naming no ticker and containing no keyword is
  invisible to it however material it is.
- **Theme momentum.** Aggregate those themes into hourly coverage rates and
  z-score each theme against its own trailing baseline. Detection is
  deterministic and free; a model is asked only to describe a theme that has
  already broken out. See
  [`algorithms/theme-momentum.md`](./algorithms/theme-momentum.md).
- Cost discipline is part of the design, not a later optimisation: a free
  deterministic pre-filter (stubs, syndicated rewrites, articles with nothing to
  read), batched requests, byte-stable system prompts so prompt caching applies,
  structured output with no prose in the extraction stage, embeddings written
  for `event` rows only, and a hard daily token budget in Redis that refuses
  rather than overspends. See
  [`algorithms/article-intel.md`](./algorithms/article-intel.md).

- **Corroboration before conviction.** No AI judgment reaches Telegram or writes
  a rating on one article. A symbol's recent readings are folded into
  _independent story clusters_ — syndicated copies of one press release collapse
  to one — and a call needs at least `AI_MIN_INDEPENDENT_SOURCES` of them
  agreeing. See [`algorithms/corroboration.md`](./algorithms/corroboration.md).
- **Cited, and the citations are checked.** The verdict chain must point at
  specific numbered articles from the evidence block it was given; any citation
  outside that block is dropped in code before it counts toward anything, so
  inventing a source makes a verdict weaker rather than stronger.
- **A composite gate, not a self-report.** Model confidence is one term of six
  in `computeConviction`, alongside corroboration, direction consistency,
  freshness, surviving-citation count and a measured track record. The bar is
  `AI_CONVICTION_THRESHOLD` (default 0.80). It is a policy score, not a
  probability. See [`algorithms/conviction.md`](./algorithms/conviction.md).
- **Every call is recorded and graded.** A verdict commits to a direction, an
  expected move and a horizon; a `forecast` row and its `forecast_citation` rows
  are written, and an hourly cron scores them against what the price actually
  did. The resulting hit rate feeds back as the calibration factor and is the
  only thing allowed to be described to a reader as accuracy. See
  [`algorithms/forecast-calibration.md`](./algorithms/forecast-calibration.md).
- **The digests are written, not printed.** The 15-minute and hourly digests are
  a model reading of the window: what moved, what news explains it, and which of
  the window's articles mattered, ranked. The hourly one also makes up to three
  predictions, each through the same corroboration and conviction gate and each
  recorded as a graded forecast. Any failure falls back to the deterministic
  digest, so a digest never depends on the LLM being healthy.

#### Deviation from §4.5, recorded deliberately

§4.5 below says deterministic rules decide and AI only explains. Phase 2 relaxes
that in one specific place at the maintainer's direction: **the AI may admit a
ticker to the tracked universe on its own reading**, announcing every admission
to Telegram, and may revise its own rating when something material changes. Do
not read the invariant as absolute any more — read these four containments
instead, which are what keep the relaxation local:

- **A hallucinated symbol cannot be admitted.** Every ticker the model emits is
  verified against the generated ticker universe before anything is written. The
  model chooses which real symbol matters; it does not get a vote on which
  symbols exist.
- **One article is never enough.** `AI_ADMISSION_CONFIDENCE` (default 0.60) is a
  _pre-filter_ deciding whether a candidate is worth one corroboration query and
  one model call. Admission itself requires a corroborated, cited verdict at
  conviction ≥ `AI_CONVICTION_THRESHOLD`, and writes a graded forecast.
- **`ticker.score` stays deterministic.** The AI writes `ai_score`, `ai_rating`,
  `ai_confidence` and `ai_rated_at`. `SignalService.rescore` keeps sole
  ownership of `score`, which is what the alert gate and the eventual decision
  engine read. The two columns sitting side by side is also what triggers a
  re-rating when they diverge.
- **Only numbers cross into the rule engine.** An AI conviction reaches rules as
  a single 0-100 value in Redis, thresholded by an ordinary evaluator
  (`ai_conviction`), so the resulting `signal` row is as structured and
  auditable as every other rule's. No model text ever reaches a decision.

### Phase 3 — Scoring & Decision Support

- Research and implement metrics/algorithms that combine into a bullish/bearish
  score with a magnitude (and eventually a certainty %) for a given ticker.
- Improve the AI summarization module's "decision" framing: it should explain
  and contextualize, but the deterministic decision module remains the sole
  thing that acts.
- Decision module (deterministic, currently `log-only` for testing) evaluates
  structured `signal` rows only — never touches AI-generated text — and can
  eventually place paper trades (e.g. via Alpaca) once trusted.

---

## 4. System Design (carried over from prior planning + pseudocode)

### 4.1 Ingestion

- One adapter per data source, behind a shared interface, so adding/swapping
  sources doesn't touch downstream code.
- REST sources: polled via a scheduler (cron-style), interval tuned per
  provider's rate limit.
- Live sources: dedicated WebSocket handler per feed.
- **The `ticker` table is the universe; `WATCHLIST` is only its seed.**
  `UniverseService` is the single source of truth for which symbols are
  ingested, and it reassigns every symbol a tier on a timer: `stream` (live
  socket, capped by `STREAM_MAX_SYMBOLS`), `poll` (bulk REST snapshots, capped
  by `POLL_MAX_SYMBOLS`) or `dormant`. Watchlist symbols are pinned to stream
  slots and never demoted; discovered candidates compete for what is left,
  ranked by sector-relative score and bounded by a per-sector quota so one hot
  industry cannot take the whole pool. The socket's subscription set is
  reconciled by diffing against the universe, never by reconnecting.
- **Discovery runs three scans into one funnel**: a 15-minute intraday pass over
  movers and most-actives, a daily premarket fundamental screen run once per
  sector, and the broad-market news scan. Candidates that clear the liquidity
  floors and move meaningfully more than their own sector's median are written
  to `ticker` with `origin='discovered'`, and their 1-minute history is
  backfilled in bulk before any rule runs — without that, a fresh candidate has
  no Redis window and every price indicator is blind to it. See
  [`algorithms/discovery-screening.md`](./algorithms/discovery-screening.md).
- The WebSocket tick handler is the hot path: normalize the tick, write to Redis
  (rolling window + latest value + trim old entries), then evaluate rules — no
  Postgres writes and no network calls on this path.
- The news poller queries both per-ticker company news for the watchlist and
  general/broad market news from every enabled adapter. General-news articles
  are normalized per related ticker, deduplicated, persisted, and fed into the
  same headline-window and buy-recommendation pipelines. An optional
  `BUY_RECOMMENDATION_PRICE_SURGE_THRESHOLD` fetches a real-time quote and
  requires the ticker's same-day percent change to exceed the threshold before a
  recommendation is created.

### 4.2 Rule Engine

- Pure, in-memory computation over the Redis rolling window: % move, volume
  ratio, RSI/moving averages, headline-count spikes/sentiment.
- Runs on every tick (price path) and on every new article (news path) via the
  same downstream trigger handler — the rule engine doesn't need to know or care
  which door a signal came in through.
- Refer to [the metrics documentation](./metrics.md) for more information on
  recommended/possible algorithms and metrics to use inside the rule engine to
  evaluate a stock.

### 4.3 Dedup / Cooldown Gate

- Before firing anything, check a per-symbol-per-rule cooldown key in Redis;
  skip if still active.
- On a fresh trigger: set the cooldown, write a durable row to the `signal`
  table, and push a job onto the queue (`template-alert` or `ai-digest`,
  depending on the rule's tier) — never await the alert send inline from the hot
  path.

### 4.4 Notification

- `template-alert` worker formats a deterministic message from the signal's
  metrics and sends it via Telegram.
- `ai-digest` worker builds the RAG-augmented prompt, calls the LLM, formats the
  result, and sends via Telegram — falling back to the template on any failure.

### 4.5 Decision Engine

- Deliberately decoupled: an independent consumer of new `signal` rows.
- Deterministic rules only; when `tradingEnabled` and the decision isn't `hold`,
  submit an order (paper trading initially) and record it.
- Never read from AI-generated output (`event` and `forecast` tables) — this is
  the code-level enforcement of "AI explains, deterministic rules decide." Still
  absolute: the Phase 2 deviation recorded above lets the AI _admit_ a ticker,
  never lets anything read those tables.

### 4.6 Data Model (Postgres via Drizzle) — indicative, refine as needed

- `signal` — every rule trigger, regardless of source path; source of truth for
  decision engine + backtesting.
- `event` — AI-generated digests + their embeddings, written after processing
  (feeds future RAG retrieval). Embeddings are `vector(1536)` via pgvector, with
  an HNSW index over cosine distance.
- `forecast` (+ `forecast_citation`) — every dated claim the AI has made, with
  the conviction breakdown that let it through and the articles it cited, graded
  against the realised move once the horizon elapses. AI output, so the decision
  engine must never read it either.
- `article_intel` (+ `article_intel_symbol`, `article_intel_theme`) — one model
  reading per article: catalyst, sentiment, forward-looking flag, novelty,
  confidence. Normalised, so symbols and themes go through junction tables.
- `theme`, `theme_snapshot` — narratives the readings name, and their coverage
  rate over time. The `sector_snapshot` pattern applied to themes.
- `bar` — historical OHLCV data per ticker.
- `news` — historical news items, separate from the Redis-held recent headline
  cache.
- `order` — records of any (paper or live) trades submitted by the decision
  engine.
- `ticker` — the symbols to watch; starts with initial watchlist and grows as
  ARTEMIS recommends more high potential symbols to watch.

---

## 5. Data Sources

| Purpose                     | Provider                | Notes                                                                                            |
| --------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------ |
| Primary market data         | Finnhub                 | 60 calls/min free tier, ~15–20 min delayed quotes, WebSocket streaming, bundled news + sentiment |
| Secondary market data       | Twelve Data             | ~800 calls/day free tier; covers forex and crypto                                                |
| Fundamentals                | Financial Modeling Prep | 30+ years history, pre-calculated ratios; ~250 requests/day free tier                            |
| Fundamentals (fallback)     | SEC EDGAR               | Free, effectively unrate-limited for occasional lookups                                          |
| Backtesting / paper trading | Alpaca                  | API-first, zero-commission US equities, free paper trading                                       |

Finnhub's bundled sentiment score should be used directly as a rule input rather
than asking the LLM to assess sentiment — this keeps the news rule tier just as
AI-free as the price rule tier. AI enters the picture only at the digest-worker
stage, regardless of which path (WebSocket or news poll) produced the signal.

---

## 6. Learning Objectives (informs how features get built, not just what)

While implementing this project, prioritize approaches that build understanding
of:

- LangChain and AI agent orchestration, including different memory types
  (short-term conversational memory vs. long-term/vector memory as used in the
  RAG pipeline here).
- Algorithms day traders commonly use to identify promising stocks (momentum,
  RSI, volume anomalies, etc.) — implement these with enough
  clarity/documentation to serve as a reference, not just a black box.
- Documentation of the algorithms themselves: as Phase 2/3 metrics are
  implemented, produce short explanatory docs (formula, intuition, known
  limitations) alongside the code.
