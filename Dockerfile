# syntax=docker/dockerfile:1
# Empty unless compose.yaml supplies the checkout's .git as the "git" build context
FROM scratch AS git

FROM node:26.14.0-alpine3.24@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f AS build
# Set by the release workflow (tag without "v", commit, owner/repo); empty = "dev" build
ARG APP_VERSION=
ARG GIT_SHA=
ARG REPOSITORY=
WORKDIR /app
# Vite bundles the app; dev dependencies stay in this stage only
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY vite.config.mjs ./
COPY scripts ./scripts
COPY src ./src
RUN --mount=type=bind,from=git,target=/git \
    APP_VERSION="${APP_VERSION}" GIT_SHA="${GIT_SHA}" REPOSITORY="${REPOSITORY}" GIT_DIR=/git \
    node scripts/build.mjs web

FROM node:26.14.0-alpine3.24@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
WORKDIR /app
# Files owned by root, process runs as non-root: app cannot modify itself
COPY --from=build /app/dist/web ./public
COPY server.mjs ./
COPY server ./server
# Static runtime needs node, not npm/corepack or their vulnerable bundled packages.
# Keep package managers in the build stage only.
# Pull Alpine security fixes released after the pinned digest (Trivy gate).
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
 && mkdir -p /data && chown node:node /data
# Player accounts (SQLite) live in /data: mount a volume there
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "server.mjs"]
