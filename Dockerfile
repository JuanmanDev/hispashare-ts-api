# syntax=docker/dockerfile:1

# --- build stage -------------------------------------------------------------
# Never use --platform=$BUILDPLATFORM here: bun --aot emits machine code for
# the build host CPU executing this stage.
FROM oven/bun:1-alpine AS builder
WORKDIR /app

# Install production deps cleanly from package-lock.json (Bun migrates it).
COPY package.json package-lock.json ./
RUN bun install --frozen-lockfile --production --ignore-scripts

COPY tsconfig.json ./
COPY src ./src
RUN mkdir -p /out \
    && bun build --compile --aot src/mcp/server.ts --outfile /out/hispashare-mcp

# --- runtime stage -----------------------------------------------------------
FROM alpine:3.21 AS runtime
WORKDIR /app

ENV NODE_ENV=production

# Match musl/Alpine libc from the builder stage and add TLS CA certs + non-root user.
RUN apk add --no-cache libstdc++ libgcc ca-certificates \
    && addgroup -S app \
    && adduser -S -G app app

COPY --from=builder --chown=app:app /out/hispashare-mcp /app/hispashare-mcp

USER app

# Credentials are supplied at run time, never baked in:
#   -e HISPASHARE_USERNAME=... -e HISPASHARE_PASSWORD=...
# or --env-file .env. The server throws on the first request without them.
# Note: --aot disables automatic .env loading by default; supply env vars via
# Docker (-e / --env-file) or the MCP client's env block.
#
# stdio transport: the container talks JSON-RPC over stdin/stdout, so it must be
# run with -i (and without -t) by the MCP client.
ENTRYPOINT ["/app/hispashare-mcp"]

LABEL org.opencontainers.image.title="hispashare-mcp" \
      org.opencontainers.image.description="MCP server and typed client for HispaShare film/series metadata and ed2k links" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="https://github.com/JuanmanDev/hispashare-ts-api"
