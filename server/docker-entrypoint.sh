#!/bin/sh
set -e

echo "Running database migrations..."
pnpm --filter server db:deploy

echo "Seeding database..."
pnpm --filter server db:seed

# The ticker universe is generated data, not source. Failure is non-fatal: the
# news pipeline falls back to cashtag-only symbol extraction without it.
echo "Refreshing ticker universe..."
pnpm --filter server universe:refresh || echo "Skipped (no FINNHUB_API_KEY or provider unreachable)"

echo "Starting server..."
exec "$@"