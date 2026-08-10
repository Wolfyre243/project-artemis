FROM node:22-alpine AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

FROM base AS build
WORKDIR /app
# Copy pnpm files
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
# Copy all packages
COPY packages/ ./packages/
# Copy target server folder
COPY server ./server/

# tsx and drizzle-kit are already server devDependencies, which the frozen
# install brings in; adding them again here targets the workspace root and fails.
RUN pnpm install --frozen-lockfile

# Build packages and server
RUN pnpm --filter @artemis/shared build
RUN pnpm --filter server build

FROM base AS runtime
WORKDIR /app
# Copy built server files
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/package.json ./server/
COPY --from=build /app/server/node_modules ./server/node_modules

# The entrypoint runs migrations (drizzle-kit needs the config + generated SQL)
# and the seed (tsx needs the TypeScript source), so both must exist at runtime.
COPY --from=build /app/server/drizzle ./server/drizzle
COPY --from=build /app/server/drizzle.config.ts ./server/
COPY --from=build /app/server/tsconfig.json ./server/
COPY --from=build /app/server/src ./server/src

# Copy built package files
COPY --from=build /app/packages ./packages
COPY --from=build /app/packages/shared/node_modules ./packages/shared/node_modules

# Copy essential root files and deps
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/pnpm-workspace.yaml ./
COPY --from=build /app/package.json ./
COPY --from=build /app/tsconfig.base.json ./

# Copy and set entrypoint
COPY ./server/docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Run the server
WORKDIR /app/server
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", "dist/main.js"]