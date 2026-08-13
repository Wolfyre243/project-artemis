-- The `event` table's embedding column is a pgvector type, so the extension has
-- to exist before the migration that creates that table runs. drizzle-kit never
-- emits CREATE EXTENSION, which is why this is a hand-written custom migration
-- ordered ahead of the generated one.
--
-- Requires the postgres image to ship pgvector — docker-compose.yaml uses
-- pgvector/pgvector:pg16 for exactly this reason.
CREATE EXTENSION IF NOT EXISTS vector;
