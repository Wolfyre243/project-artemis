#!/bin/sh
set -e

echo "Running database migrations..."
pnpm --filter server db:deploy

echo "Seeding database..."
pnpm --filter server db:seed

echo "Starting server..."
exec "$@"