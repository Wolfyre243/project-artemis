# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with
code in this repository.

## Project

Project Artemis is a trading assistant that ingests market data (prices, volume,
news), evaluates deterministic rules against it, and sends Telegram alerts. A
later phase adds an isolated LangChain/RAG summarization layer and a scoring
system. **Phase 1 of `docs/PLAN.md` is implemented**: ingestion (Finnhub
WebSocket + REST polling fallback, Alpaca bulk snapshots/bars, FMP sector
screening, Twelve Data quotes/bars), a dynamic tracked universe with market-wide
discovery, Redis rolling state, the deterministic rule engine, the cooldown
gate, durable `signal` rows, BullMQ-dispatched Telegram alerts, broad-market
news scanning with buy recommendations, and two Telegram digests (5-minute and
hourly). **Phase 2 of `docs/PLAN.md` is implemented**: a LangChain/OpenAI layer
in `server/src/ai/` covering batched article intelligence, AI ticker admission,
theme-momentum detection, half-hourly re-rating, and the RAG digest worker on
the `ai-digest` queue. Phase 3 (decision engine) is not started.

Two docs carry the design intent and should be read before adding features:

- `docs/PLAN.md` — objectives, phased roadmap, system design (ingestion, rule
  engine, dedup/cooldown gate, notification, decision engine), intended data
  model, data sources, and learning objectives.
- `docs/metrics.md` — catalogue of scoring metrics/algorithms the rule engine is
  meant to draw from.
- `docs/algorithms/` — one document per implemented indicator (formula,
  intuition, parameters, limitations). Add one alongside any new indicator.

Architectural invariant from the plan: **AI explains, deterministic rules
decide.** The decision engine reads structured `signal` rows only and must never
consume AI-generated text.

**One deliberate exception, recorded in `docs/PLAN.md` Phase 2:** the AI layer
may admit a ticker to the universe on its own reading and may revise its own
rating. Read the four containments in that section before changing anything in
`server/src/ai/` — a hallucinated symbol cannot be admitted, one article is
never enough (a corroborated, cited verdict at conviction ≥
`AI_CONVICTION_THRESHOLD` is), `ticker.score` stays deterministic, and only
numbers cross into the rule engine.

## Commands

pnpm workspace. Run from repo root; server scripts via `--filter server`.

```sh
pnpm install
pnpm --filter server start:dev      # nest start --watch
pnpm --filter server build          # nest build
pnpm --filter server lint           # eslint --fix
pnpm --filter server format         # prettier --write
pnpm --filter server test           # jest, matches src/**/*.spec.ts
pnpm --filter server test:watch
pnpm --filter server test:cov
pnpm --filter server test:e2e       # needs test/jest-e2e.json (not present yet)
pnpm --filter server db:generate    # drizzle-kit generate (writes server/drizzle/)
pnpm --filter server db:deploy      # drizzle-kit migrate
pnpm --filter server db:seed        # tsx src/db/seed.ts
pnpm --filter server universe:refresh  # regenerate server/data/ticker-universe.json
pnpm --filter server news:fingerprint  # one-off: backfill news.headline_fingerprint
pnpm --filter @artemis/shared build    # tsc, required before the server typechecks
pnpm --filter @artemis/shared typecheck
```

Single test: `pnpm --filter server exec jest path/to/file.spec.ts -t "name"`.

Stack: `docker compose up` from root brings up postgres:16, redis:7-alpine, and
the server. Requires root `.env` (`DB_USER`, `DB_PASSWORD`, `DB_NAME`, host port
overrides — see `.env.example`) and `server/.env` (see `server/.env.example`).
The server container's entrypoint runs migrations, seeds, refreshes the ticker
universe (non-fatal), then starts.

Host ports are deliberately non-default (postgres 55432, redis 6380,
server 3001) so the stack coexists with other local databases; container ports
are unchanged. Running the server on the host at the same time as the compose
`server` needs a different `PORT` in `server/.env`.

`tsx` cannot emit decorator metadata, so scripts that boot the Nest container
must run compiled (`node dist/main.js`), not through `tsx`.

## Layout

- `server/` — NestJS app, the only real code today. Feature modules:
  `market-data/` (adapters + registry), `state/` (Redis rolling windows),
  `rules/` (indicators + evaluators + engine), `ingestion/` (stream, quote
  poller, bar writer), `universe/` (which symbols are tracked, and at what
  tier), `discovery/` (market-wide scans, sector stats, bar backfill),
  `signals/` (cooldown gate, persistence, scoring), `news/` (poller, symbol
  extraction, recommendations), `notifications/` (Telegram, alert and digest
  workers), `queue/` (BullMQ wiring), `market/` (session clock), `ai/`
  (LangChain chains, article intelligence, corroboration, conviction, verdicts,
  admission, themes, re-rating, forecasts, RAG digest worker, AI-written
  periodic digests).
- `packages/shared/` — `@artemis/shared`, Zod schemas + inferred types shared
  across packages: `Tick`, `Quote`, `Bar`, `NewsArticle`, `Signal`. Emits
  CommonJS so the CommonJS server can require it; run its `build` before
  typechecking the server. DTOs shared between server and a future client belong
  here, not duplicated.
- `client/` — not implemented; commented out in `tsconfig.json` and
  `docker-compose.yaml`.

## Conventions

**Config.** Every env var is declared in `server/src/config/env.schema.ts` (Zod)
and validated at boot via `ConfigModule.forRoot({ validate })`. Nothing reads
`process.env` directly outside `env.schema.ts`, `drizzle.config.ts`, `seed.ts`,
and `src/tools/*` (standalone scripts that never boot Nest). Config is consumed
through small `@Injectable()` `*ConfigProvider` classes grouped by concern
(system, database, redis, telegram, market-data, ingestion, recommendation) that
wrap `ConfigService` and expose `public readonly` fields assigned in the
constructor. Adding a new env var means: schema entry, provider field, and an
entry in `server/.env.example`.

**Modules.** Infrastructure clients are provided via `useFactory` under an
exported string token constant (`DATABASE_CLIENT_TOKEN`, `REDIS_CLIENT_TOKEN`),
not via service wrapper classes. Inject with `@Inject(TOKEN)`.

**Imports.** `@/*` maps to `server/src/*` — use it for cross-directory imports
inside the server; relative paths within a directory.

**TypeScript.** `strict` with `noUncheckedIndexedAccess`, ESM-ish nodenext
module resolution, decorators enabled. Root `tsconfig.base.json` holds the
shared options; per-package tsconfigs extend it.

**Formatting.** Prettier at repo root: single quotes, semicolons, 2 spaces,
80-col print width, trailing commas everywhere, `proseWrap: always` (so markdown
is hard-wrapped at 80 too). Run `format` rather than hand-wrapping.

## Database

Drizzle ORM `1.0.0-rc.4` over PostgreSQL with **pgvector**
(`docker-compose.yaml` uses `pgvector/pgvector:pg16`, which is `postgres:16`
plus the extension, so an existing data volume carries over). `event.embedding`
is `vector('embedding', { dimensions: 1536 })` with an HNSW index over
`vector_cosine_ops`; `drizzle-kit` never emits `CREATE EXTENSION`, so the
extension lives in the hand-written `20260813092712_enable_pgvector` migration
that is ordered ahead of the table migration. The two images are built on
different Debian bases, so a volume created under `postgres:16` logs a
`collation version mismatch` warning on every connection after the swap; it is
cosmetic, and one `ALTER DATABASE artemis REFRESH COLLATION VERSION;` clears it.
Note this is the RC line — relations use the new
`defineRelations(schema, (r) => ...)` API in `server/src/db/relations.ts`, kept
in a separate file from the tables and passed into
`drizzle({ connection, relations })`. Do not use the legacy `relations()`
helper.

- `server/src/db/schema.ts` — tables only, one `pgTable` per entity.
- `server/src/db/column.helpers.ts` — shared column groups (`timestamps`) spread
  into tables with `...timestamps`.
- `server/src/db/seed.ts` — idempotent seeding via `onConflictDoUpdate`, keyed
  on natural keys (`ticker.symbol`, `rule.name`); it describes desired state, so
  re-seeding re-enables a rule disabled by hand.

Schema rules:

- **Keep the schema normalised at all times.** No repeated or derivable columns,
  no comma-delimited lists in a column; many-to-many goes through a junction
  table with a composite `primaryKey({ columns: [...] })` (see `ticker_news`).
- Explicit `snake_case` column names as the first argument to every column
  builder; camelCase property names.
- Foreign keys declare `onDelete` / `onUpdate` behaviour explicitly.
- `uuid('id').defaultRandom().primaryKey()` for surrogate keys; natural keys
  where they exist (`ticker.symbol`).
- Timestamps are `withTimezone: true`.
- Adding or changing a table requires a generated migration — schema edits alone
  do not reach the database.

## Current state

Phase 1 is complete and verified against live providers, and the ingestion
universe is now dynamic rather than watchlist-bound. Worth knowing:

- **The `ticker` table is the universe; `WATCHLIST` is only its seed.**
  `UniverseService` (`server/src/universe/`) is the single source of truth for
  what gets ingested — nothing in the ingestion path reads
  `SystemConfigProvider.watchlist` any more. It reconciles the env var into
  `ticker` at boot, then reassigns every symbol a tier every 60s via the pure
  `universe.allocator.ts`: `stream` (capped by `STREAM_MAX_SYMBOLS`, default
  50), `poll` (bulk snapshots, `POLL_MAX_SYMBOLS`, default 150), or `dormant`.
  Watchlist symbols are pinned to stream and never demoted.
- **Discovery is deterministic and sector-quota'd.** Three scans feed one funnel
  — intraday movers/most-actives (15m), a daily per-sector FMP screen, and the
  existing news scan. Admitted candidates get their 1m history backfilled in
  bulk _before_ rules run; without that a discovered symbol has no Redis window
  and every price indicator is blind to it. See
  `docs/algorithms/discovery-screening.md`.
- **Rules live in the database.** `rule` rows carry `type`, `params` (jsonb),
  `tier` and `cooldownSeconds`; `server/src/rules/rule.registry.ts` maps each
  `rule_type` to an evaluator and is a total `Record`, so adding an enum value
  without an evaluator is a compile error. Thresholds are tunable without a
  redeploy — `RuleService` refreshes its cache every 60s.
- **Indicators return `null`, never a guess.** Too little history, a zero
  denominator or a flat sample all mean "no opinion", and rules do not fire.
- **The gate is `SET NX EX`**, one atomic command in
  `MarketStateService.claimCooldown` — not GET-then-SET.
- **The hot path touches Redis only.** Bar persistence runs on its own cron; the
  tick handler never writes to Postgres or makes a network call.
- **Signals are always persisted; only alerts are gated.** `SignalService`
  rescores before deciding, and a `origin='discovered'` ticker alerts only once
  its score clears `DISCOVERY_ALERT_SCORE_THRESHOLD` (default 70). Watchlist
  tickers always alert. Suppressed signals still appear in the digests.
- **Price rules are session-gated** (regular session only) unless
  `EVALUATE_OUTSIDE_REGULAR_SESSION=true`. News rules always run.
- **The AI layer is off by default and inert when off.** `AI_ENABLED=false` (the
  default) or a blank `OPENAI_API_KEY` means `AiConfigProvider.enabled` is
  false: no jobs are enqueued, no scheduler is registered, and `ai`-tier signals
  take the template path — Phase 1 behaviour exactly, the way
  `DISCOVERY_ENABLED=false` restores pre-discovery behaviour.
- **The digest worker never drops an alert.** Any failure in `AiDigestProcessor`
  — bad key, timeout, exhausted budget, malformed response — enqueues
  `TEMPLATE_ALERT_JOB` for the same signal. `ai`-tier jobs are queued with
  `attempts: 1`, overriding the global `attempts: 3`, because retrying an LLM
  twice more only spends money to reach the same fallback.
- **No AI judgment reaches Telegram on one article.** `VerdictService` is the
  single door: corroborate (free SQL, and it refuses before the model is called
  when the evidence is thin) → verdict chain → `validateVerdict` → composite
  `computeConviction` ≥ `AI_CONVICTION_THRESHOLD` (0.80). Admission and re-rate
  both go through it, on purpose — a laxer second path would admit on evidence
  the first refuses. See `docs/algorithms/{corroboration,conviction}.md`.
- **A citation that does not resolve is dropped, and the drop costs the model.**
  `validateVerdict` matches every `articleIndex` against the evidence block
  actually supplied; only surviving citations feed the citation factor and the
  `too_few_citations` blocker. Same containment as verifying a ticker against
  the universe, applied to sources.
- **Every accepted call is recorded and graded.** `forecast` +
  `forecast_citation` hold the claim and its provenance; `ForecastService.grade`
  scores the direction hourly and the hit rate returns as a calibration
  multiplier. Below `AI_CALIBRATION_MIN_SAMPLES` the multiplier is exactly 1 and
  no track record is printed — conviction is a policy score, not an accuracy
  claim, and no Telegram string may say otherwise.
- **Both digests are AI-written, with the template as fallback.**
  `DigestProcessor` gathers the window (via `DigestRepository`, shared so the
  two renderers cannot disagree) and hands it to `AI_DIGEST_QUEUE` by job name;
  `WindowDigestService` summarises it, ranks the window's articles, and — hourly
  — makes up to three predictions through the same conviction gate. Any failure
  re-enqueues the digest job with `force: true` for a deterministic render.
- **Telegram volume has three levers.** `ALERT_TEMPLATE_MODE=digest` (default)
  stops template-tier signals sending individually — they are still persisted,
  rescored and included in the digests; `NOTIFY_SYMBOL_COOLDOWN_SECONDS` is a
  global per-symbol floor in `AlertProcessor` that the per-rule cooldown cannot
  provide, since it cannot see the other rules; `DIGEST_MAX_MOVES` caps the
  hourly price block that used to be unbounded.
- **Every LLM call goes through `AiBudgetService.spend`.** It reserves an
  estimate in `budget:openai:tokens:YYYY-MM-DD` before the call and reconciles
  the real usage after, mirroring the FMP daily-request budget and for the same
  reason: a restart loop is when a budget is most easily burned.
- **`ticker.score` and `ticker.ai_score` are separate columns on purpose.**
  `SignalService.rescore` rewrites `score` on every signal, so an AI write there
  would be clobbered within minutes and would feed model output into the
  deterministic scorer. Their divergence is what triggers a re-rate.
- **All Telegram output goes through `ALERTS_QUEUE`.** `AlertProcessor` switches
  on `job.name` and handles `AI_MESSAGE_JOB` (pre-rendered MarkdownV2) alongside
  `TEMPLATE_ALERT_JOB`, because its `limiter` is the only thing keeping the bot
  under Telegram's per-chat ceiling and a second limiter would let two writers
  jointly exceed it.
- **AI cost control is deterministic pre-filtering, not prompt tuning.**
  `readingRejection` drops stubs, syndicated rewrites (normalised-headline
  fingerprint in Redis) and articles with nothing to read, all for free, before
  anything is batched. Theme detection is entirely free; the model is only asked
  to describe a breakout already found by `computeThemeMomentum`.
- `server/data/ticker-universe.json` is generated, gitignored data (~28k
  symbols). Without it, symbol extraction degrades to cashtags only.
- Tests are colocated `*.spec.ts` and cover the pure logic — indicators, market
  clock, alert formatting, scoring, symbol extraction, and the AI layer's pure
  halves (reading filter, intel validator, event text, theme momentum, re-rate
  trigger, corroboration, conviction, verdict/digest validators, forecast
  grading, AI formatters). Services with I/O are currently verified by running
  the stack, not by unit tests. **There is no mocking infrastructure at all** —
  no `jest.mock`, no `Test.createTestingModule` — so anything worth testing is
  extracted into a pure function and the LLM stays out of the suite entirely.
  Keep it that way. `jest.moduleNameMapper` resolves `@/*` so specs can import
  across directories.
- `test:e2e` still points at `test/jest-e2e.json`, which does not exist.
- `client/` is still unimplemented.
