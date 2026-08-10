# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with
code in this repository.

## Project

Project Artemis is a trading assistant that ingests market data (prices, volume,
news), evaluates deterministic rules against it, and sends Telegram alerts. A
later phase adds an isolated LangChain/RAG summarization layer and a scoring
system. **In early development** — most of the pipeline described in
`docs/PLAN.md` does not exist yet.

Two docs carry the design intent and should be read before adding features:

- `docs/PLAN.md` — objectives, phased roadmap, system design (ingestion, rule
  engine, dedup/cooldown gate, notification, decision engine), intended data
  model, data sources, and learning objectives.
- `docs/metrics.md` — catalogue of scoring metrics/algorithms the rule engine is
  meant to draw from.

Architectural invariant from the plan: **AI explains, deterministic rules
decide.** The decision engine reads structured `signal` rows only and must never
consume AI-generated text.

## Commands

pnpm workspace. Run from repo root; server scripts via `--filter server`.

```sh
pnpm install
pnpm --filter server start:dev      # nest start --watch
pnpm --filter server build          # nest build
pnpm --filter server lint           # eslint --fix (config currently commented out)
pnpm --filter server format         # prettier --write
pnpm --filter server test           # jest, matches src/**/*.spec.ts
pnpm --filter server test:watch
pnpm --filter server test:cov
pnpm --filter server test:e2e       # needs test/jest-e2e.json (not present yet)
pnpm --filter server db:deploy      # drizzle-kit migrate
pnpm --filter server db:seed        # tsx src/db/seed.ts
pnpm --filter shared typecheck      # tsc --noEmit
```

Single test: `pnpm --filter server exec jest path/to/file.spec.ts -t "name"`.

Migrations are generated with `pnpm --filter server exec drizzle-kit generate`
(no wrapper script yet); output goes to `server/drizzle/`.

Stack: `docker compose up` from root brings up postgres:16, redis:7-alpine, and
the server. Requires root `.env` (`DB_USER`, `DB_PASSWORD`, `DB_NAME` — see
`.env.example`) and `server/.env` (see `server/.env.example`). The server
container's entrypoint runs migrations, then seeds, then starts.

## Layout

- `server/` — NestJS app, the only real code today.
- `packages/shared/` — `@artemis/shared`, Zod schemas + inferred types shared
  across packages. Currently an empty barrel; DTOs shared between server and a
  future client belong here, not duplicated.
- `client/` — not implemented; commented out in `tsconfig.json` and
  `docker-compose.yaml`.

## Conventions

**Config.** Every env var is declared in `server/src/config/env.schema.ts` (Zod)
and validated at boot via `ConfigModule.forRoot({ validate })`. Nothing reads
`process.env` directly outside `env.schema.ts`, `drizzle.config.ts`, and
`seed.ts`. Config is consumed through small `@Injectable()` `*ConfigProvider`
classes grouped by concern (system, database, redis, telegram, market-data) that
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
- `server/src/db/seed.ts` — idempotent seeding via `onConflictDoUpdate`.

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

## Current state (things that are stubbed or inconsistent)

Useful to know before assuming something works:

- `AppModule` imports nothing — `AppConfigModule`, `DatabaseModule`, and
  `RedisModule` are not wired in, and `/health` is the only route.
- `AppConfigModule` lists providers under `exports` but has no `providers`
  array; `MarketDataConfigProvider` is not registered at all even though
  `main.ts` resolves it.
- `server/eslint.config.mjs` and `redis.service.ts` are entirely commented out.
- `seed.ts` seeds `rule` rows with `type` and `tier` fields that do not exist on
  the `rule` table (the corresponding pgEnums are commented out in `schema.ts`).
- No migrations have been generated; `server/drizzle/` does not exist.
- No tests exist yet.
