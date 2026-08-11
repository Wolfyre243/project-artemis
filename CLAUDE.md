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
hourly). Phases 2 and 3 (AI/RAG, decision engine) are not started.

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
  workers), `queue/` (BullMQ wiring), `market/` (session clock).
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

Drizzle ORM `1.0.0-rc.4` over PostgreSQL. Note this is the RC line — relations
use the new `defineRelations(schema, (r) => ...)` API in
`server/src/db/relations.ts`, kept in a separate file from the tables and passed
into `drizzle({ connection, relations })`. Do not use the legacy `relations()`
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
- `ai`-tier signals currently fall back to the template alert: the `ai-digest`
  queue is registered but has no worker until Phase 2, and a queue with no
  consumer would just leak.
- `server/data/ticker-universe.json` is generated, gitignored data (~28k
  symbols). Without it, symbol extraction degrades to cashtags only.
- Tests are colocated `*.spec.ts` and cover the pure logic — indicators, market
  clock, alert formatting, scoring, symbol extraction. Services with I/O are
  currently verified by running the stack, not by unit tests.
- `test:e2e` still points at `test/jest-e2e.json`, which does not exist.
- `client/` is still unimplemented.
