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

# Trivy cannot see the Node.js binary in this image; scripts/check-node-release.sh checks its version.
FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS production
ARG SOURCE_REVISION=unversioned
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
WORKDIR /app
# An edge reports this revision to its central installation (E04 staged upgrades).
ENV NODE_ENV=production SOURCE_REVISION=$SOURCE_REVISION
# The runtime needs no package manager, and npm's own dependencies would only add findings.
RUN apk upgrade --no-cache && apk add --no-cache ca-certificates tzdata \
    && rm -rf /usr/local/lib/node_modules /opt/yarn* /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn*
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
