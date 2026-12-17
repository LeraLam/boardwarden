# Build the static site, then serve it with Caddy. Build context: the repository root.
#   docker build -f site/Dockerfile -t boardwarden-site .
# Debian image, like the CI: the same dependencies are installed in both.
FROM node:26 AS build
WORKDIR /app
# The manifests first: the layer of "npm ci" is rebuilt only when the dependencies change. Docker's
# COPY with a wildcard would flatten the folders, so each workspace is listed (add a line here when
# a workspace is added to the root package.json).
COPY package.json package-lock.json ./
COPY packages/client/package.json packages/client/
COPY packages/core/package.json packages/core/
COPY packages/replay/package.json packages/replay/
COPY packages/server/package.json packages/server/
COPY packages/store-jsonl/package.json packages/store-jsonl/
COPY packages/three/package.json packages/three/
COPY examples/connect-four/package.json examples/connect-four/
COPY examples/goose/package.json examples/goose/
COPY examples/poker/package.json examples/poker/
COPY examples/threejs/package.json examples/threejs/
COPY site/package.json site/
RUN npm ci
# Then the whole repository: the site reads packages/ (API reference, version badge) and examples/.
COPY . .
# The "prebuild" script of the site generates the API reference with typedoc.
RUN npm run build --workspace site

FROM caddy:2-alpine
# Caddy runs as a user without privileges and writes only to /data and /config.
RUN adduser -D -u 10001 caddy-site \
  && mkdir -p /data /config \
  && chown -R 10001 /data /config /srv
COPY --from=build /app/site/dist /srv
COPY site/Caddyfile /etc/caddy/Caddyfile
USER 10001
EXPOSE 8080
# BusyBox wget is in caddy:2-alpine. Port 8080 and the root route are those of the Caddyfile.
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/ > /dev/null || exit 1
