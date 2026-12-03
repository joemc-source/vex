FROM node:22-bookworm-slim AS builder

WORKDIR /build

COPY backend/package*.json ./backend/
RUN npm --prefix backend ci

COPY frontend/package*.json ./frontend/
RUN npm --prefix frontend ci

COPY VERSION ./VERSION
COPY backend/ ./backend/
COPY frontend/ ./frontend/

RUN npm --prefix backend run build && npm --prefix frontend run build

FROM node:22-bookworm-slim AS runtime

ARG VEX_COMMIT_SHA=""

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/* \
    && groupadd -g 1001 vex && useradd -u 1001 -g vex -m -s /bin/bash vex

WORKDIR /app

COPY --from=builder /build/VERSION ./VERSION
COPY --from=builder /build/backend/package*.json ./backend/
RUN npm --prefix backend ci --omit=dev

COPY --from=builder /build/backend/dist ./backend/dist
COPY --from=builder /build/frontend/dist ./frontend/dist

RUN mkdir -p /app/data && chown -R vex:vex /app

USER vex

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
ENV DATA_DIR=/app/data
ENV VEX_COMMIT_SHA=${VEX_COMMIT_SHA}

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:8080/api/health || exit 1

CMD ["node", "backend/dist/index.js"]
