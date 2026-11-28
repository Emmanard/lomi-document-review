# syntax=docker/dockerfile:1
# One Dockerfile, several targets: migrate, api, worker, web.

FROM node:22-bookworm-slim AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@12.23.0 --activate
WORKDIR /app

# Manifests only, so dependency layers cache independently of source changes.
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/extraction/package.json packages/extraction/package.json

FROM manifests AS build
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm turbo run build

FROM manifests AS runtime
ENV NODE_ENV=production TURBO_TELEMETRY_DISABLED=1
RUN pnpm install --frozen-lockfile --prod
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/packages/extraction/dist packages/extraction/dist
COPY --from=build /app/packages/db/dist packages/db/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/worker/dist apps/worker/dist
COPY packages/db/prisma packages/db/prisma
COPY fixtures fixtures
RUN cd packages/db && ./node_modules/.bin/prisma generate
USER node

FROM runtime AS migrate
WORKDIR /app/packages/db
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && node dist/seed-cli.js"]

FROM runtime AS api
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]

FROM runtime AS worker
CMD ["node", "apps/worker/dist/main.js"]

# Static UI served by nginx; /api is proxied to the api service with the prefix stripped.
FROM nginx:1.27-alpine AS web
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
