# syntax=docker/dockerfile:1
# TRUST NOBODY — single-service image: Fastify + Socket.IO + built React client.
# Works with SQLite (default, volume at /data) or PostgreSQL (pass DATABASE_URL).
FROM node:22-bookworm-slim

WORKDIR /app

# GAME_PORT is the local default; PORT (set by some hosts) takes priority.
# PUBLIC_URL, ALLOWED_ORIGINS and DATABASE_URL are provided at run time.
ENV NODE_ENV=production \
    GAME_HOST=0.0.0.0 \
    GAME_PORT=8787 \
    DATABASE_PATH=/data/trust-nobody.db

# npm ci skips devDependencies when NODE_ENV=production, but the build and the
# server (vite, tsx) need them, so include them explicitly.
COPY package.json package-lock.json ./
RUN npm ci --include=dev

# Build the client and copy the server sources.
COPY . .
RUN npm run build && mkdir -p /data

EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || process.env.GAME_PORT || 8787) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
