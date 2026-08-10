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

RUN pnpm install --frozen-lockfile
RUN pnpm add -D tsx drizzle-kit

# Build packages and server
RUN pnpm --filter shared build
RUN pnpm --filter server build

FROM base AS runtime
WORKDIR /app
# Copy built server files
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/package.json ./server/
COPY --from=build /app/server/node_modules ./server/node_modules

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
CMD ["node", "dist/src/main.js"]