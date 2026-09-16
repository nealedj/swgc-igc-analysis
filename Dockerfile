# One image for the API (which also serves the built web app) and the sync job.
# Build on the ARM host itself: better-sqlite3 ships prebuilt linux-arm64 binaries, so no
# compiler toolchain is needed.
FROM node:22-bookworm-slim AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/sync/package.json packages/sync/
COPY packages/api/package.json packages/api/
COPY packages/web/package.json packages/web/

FROM base AS web
RUN pnpm install --frozen-lockfile --filter "@swgc/web..."
COPY packages/core packages/core
COPY packages/web packages/web
RUN pnpm --filter @swgc/web build

FROM base AS runtime
ENV NODE_ENV=production
RUN pnpm install --frozen-lockfile --prod --filter "@swgc/api..." --filter "@swgc/sync..."
COPY packages packages
COPY --from=web /app/packages/web/dist packages/web/dist
ENV DATA_DIR=/data HOST=0.0.0.0 PORT=8080 WEB_DIST=/app/packages/web/dist
USER node
EXPOSE 8080
CMD ["node", "packages/api/src/server.ts"]
