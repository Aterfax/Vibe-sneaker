# syntax=docker/dockerfile:1

# Build the production bundle, then prune to runtime dependencies only.
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build \
  && npm prune --omit=dev

# Runtime: Express relay + built static scope. The server runs TypeScript
# directly via Node's type stripping (Node >= 22.18), so server.ts and
# server-utils.ts ship as source alongside dist/.
FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

LABEL org.opencontainers.image.title="Linesman GCI" \
      org.opencontainers.image.description="Browser-based Ground-Controlled Intercept radar scope for DCS World, with live Tacview ACMI feeds, BRAA vectoring, watch zones and threat rings." \
      org.opencontainers.image.source="https://github.com/Aterfax/Vibe-sneaker" \
      org.opencontainers.image.licenses="MIT"

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server.ts ./server.ts
COPY --from=build /app/server-utils.ts ./server-utils.ts
COPY --from=build /app/config ./config

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD-SHELL wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1

CMD ["node", "server.ts"]
