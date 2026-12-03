# syntax=docker/dockerfile:1.7

# -----------------------------------------------------------------------------
# Stage 1: Build the standalone SPA / native BI components bundle
# -----------------------------------------------------------------------------
FROM node:20-slim AS ui-builder

WORKDIR /src/packages/components

COPY packages/components/package*.json ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

COPY packages/components/ ./
RUN npm run build && npm run build:static && \
    mkdir -p /ui-dist && \
    if [ -d dist ]; then \
      cp -a dist/. /ui-dist/; \
    elif [ -d /src/python/dot_apps/static ]; then \
      cp -a /src/python/dot_apps/static/. /ui-dist/; \
    fi

# -----------------------------------------------------------------------------
# Stage 2: Install Malloy semantic-layer execution engine production deps
# -----------------------------------------------------------------------------
FROM node:20-slim AS malloy-builder

WORKDIR /opt/malloy-engine

COPY packages/malloy-engine/package*.json ./
RUN npm ci --omit=dev

COPY packages/malloy-engine/src ./src

# -----------------------------------------------------------------------------
# Stage 3: Production runtime (Python 3.12 + Node 20 + malloy-engine + dot-apps)
# -----------------------------------------------------------------------------
FROM python:3.12-slim AS runtime

ARG DOT_APPS_EXTRAS=""

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    DOT_APPS_MALLOY_ENGINE_DIR=/opt/malloy-engine

# Minimal OS dependencies (libstdc++6 for Node/DuckDB native modules, ca-certificates for TLS)
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      ca-certificates \
      libstdc++6 \
      bubblewrap && \
    rm -rf /var/lib/apt/lists/*

# Copy Node 20 runtime binary and prebuilt malloy-engine from Stage 2
COPY --from=malloy-builder /usr/local/bin/node /usr/local/bin/node
COPY --from=malloy-builder /opt/malloy-engine /opt/malloy-engine

# Copy uv for fast, deterministic Python package installation
COPY --from=ghcr.io/astral-sh/uv:0.6 /uv /usr/local/bin/uv

WORKDIR /app

COPY pyproject.toml README.md LICENSE llms.txt ./
COPY examples ./examples
COPY skills ./skills
COPY python ./python
RUN rm -rf ./python/dot_apps/static
COPY --from=ui-builder /ui-dist ./python/dot_apps/static

RUN if [ -n "${DOT_APPS_EXTRAS}" ]; then \
      uv pip install --system --no-cache ".[${DOT_APPS_EXTRAS}]"; \
    else \
      uv pip install --system --no-cache "."; \
    fi

# Create non-root runtime user and workspace directory
RUN groupadd --system dotapps && \
    useradd --system --gid dotapps --create-home --home-dir /home/dotapps dotapps && \
    mkdir -p /workspace/apps && \
    chown -R dotapps:dotapps /workspace /home/dotapps

WORKDIR /workspace
USER dotapps

EXPOSE 8501

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8501/healthz', timeout=3)" || exit 1

ENTRYPOINT ["dot-app", "serve", "/workspace/apps", "--host", "0.0.0.0", "--port", "8501"]
