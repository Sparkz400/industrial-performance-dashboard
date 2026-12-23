# JavaScript output and npm prebuilds are portable, so only the runtime stage runs per target architecture.
FROM --platform=$BUILDPLATFORM node:24-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY client/package.json client/package.json
COPY server/package.json server/package.json
RUN npm ci --ignore-scripts
COPY shared/ shared/
COPY client/ client/
COPY server/ server/
RUN npm run build

FROM --platform=$BUILDPLATFORM node:24-trixie-slim AS dependencies
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY client/package.json client/package.json
COPY server/package.json server/package.json
RUN npm ci --omit=dev --workspace=server --workspace=shared --ignore-scripts

# shortcut: Wolfi has no Node 24.24.0 security release yet; go back to `apk add nodejs-24` once it does, because
# Trivy cannot see this copied binary. Until then scripts/check-node-release.sh checks its version before scans pass and images publish.
FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS node-runtime

FROM cgr.dev/chainguard/wolfi-base:latest@sha256:24f549a7fcace88e69b9557941168c74645688ecc4acf7fb6d734a6b74e9019d AS production
ARG SOURCE_REVISION=unversioned
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
WORKDIR /app
# An edge reports this revision to its central installation (E04 staged upgrades).
ENV NODE_ENV=production SOURCE_REVISION=$SOURCE_REVISION
# wolfi-base pins exact versions in its world file, which turns `apk upgrade` into a no-op.
RUN sed -i 's/=.*//' /etc/apk/world && apk upgrade --no-cache && apk add --no-cache libstdc++ ca-certificates tzdata \
    && addgroup -g 1000 node && adduser -D -u 1000 -G node node
COPY --from=node-runtime /usr/local/bin/node /usr/bin/node
COPY --from=dependencies /app/node_modules node_modules
COPY --from=dependencies /app/package.json package.json
COPY --from=dependencies /app/server server
COPY --from=dependencies /app/shared shared
COPY --from=build --chown=node:node /app/shared/dist shared/dist
COPY --from=build --chown=node:node /app/server/dist server/dist
COPY --from=build --chown=node:node /app/server/drizzle server/drizzle
COPY --from=build --chown=node:node /app/client/dist server/public
COPY --chown=node:node scripts/test-runtime.mjs scripts/test-recovery.mjs scripts/test-opcua-overflow.mjs scripts/
RUN mkdir -p server/data server/certificates server/logs server/reports && chown -R node:node server
WORKDIR /app/server
USER node
EXPOSE 3000
CMD ["sh", "-c", "node dist/src/database/migrate.js && exec node dist/app.js"]
