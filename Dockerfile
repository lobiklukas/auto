# The self-hosted image: the Bun server (default command) and, with
# `bun src/executor/main.ts`, the executor worker. See deploy/vm/README.md.
ARG BUN_VERSION=1.4.5
ARG DOCKER_CLI_VERSION=29.10.2

FROM oven/bun:${BUN_VERSION} AS manifests
WORKDIR /app
COPY package.json bun.lock ./
COPY packages packages

# Every dependency, to build the UI with Vite.
FROM manifests AS build
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

# Only what the server and the worker import at run time.
FROM manifests AS runtime-deps
RUN bun install --frozen-lockfile --production

# The docker CLI and buildx for the worker's container runtime (it talks to the host's daemon).
FROM docker:${DOCKER_CLI_VERSION}-cli AS docker-cli

FROM oven/bun:${BUN_VERSION}-slim
# git: the worker keeps mirrors of automation repositories and a checkout per run.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/* \
  && install -d -o bun -g bun /srv/auto/data /srv/auto/state /srv/auto/mirrors
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-buildx /usr/local/libexec/docker/cli-plugins/docker-buildx
WORKDIR /app
ENV NODE_ENV=production \
  HOST=0.0.0.0 \
  PORT=8080 \
  AUTO_DB_PATH=/srv/auto/data/auto.db \
  AUTO_STATE_ROOT=/srv/auto/state \
  AUTO_MIRRORS_DIR=/srv/auto/mirrors
COPY --from=runtime-deps /app/node_modules node_modules
COPY --from=runtime-deps /app/packages packages
COPY package.json tsconfig.json ./
COPY migrations migrations
COPY examples examples
COPY src src
COPY --from=build /app/dist dist
USER bun
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT ?? '8080') + '/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["bun", "src/platform/bun/main.ts"]
