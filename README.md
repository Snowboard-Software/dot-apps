# Dot Apps (`dot-apps`)

[![CI](https://github.com/Snowboard-Software/dot-apps/actions/workflows/ci.yml/badge.svg)](https://github.com/Snowboard-Software/dot-apps/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776ab.svg)](https://www.python.org/)
[![Node 20+ (optional for Malloy)](https://img.shields.io/badge/node-20%2B%20optional%20for%20Malloy-339933.svg)](https://nodejs.org/)

**Open-source, self-hostable interactive data application runtime for declarative `.app` files.**
Combine native BI charts, hierarchical & pivot tables, KPI sparklines, literal **SQL**, literal **Malloy** semantic models, and interactive **Python** (`pandas`, `plotly`, sliders, file uploads, actions) in single Git-diffable HTML files — with **zero LLM tokens required**.

---

## Quickstart

```bash
# Try the 4-app showcase instantly — no clone or setup required
uvx dot-apps hello

# Or install and launch
pip install dot-apps
dot-app hello

# Create your own workspace
dot-app init my-apps --template sql   # or --template malloy | --template python
dot-app dev my-apps --open
```

### Understand `.app` Syntax in 5 Seconds

```html
<!doctype html>
<html>
<head>
  <title>Revenue Pulse</title>
  <filter name="region" type="select" options="EMEA, US, APAC" />
  <query name="rev" type="raw-sql">
    SELECT month, region, SUM(revenue) AS revenue FROM read_csv_auto('sales.csv')
    WHERE ($region IS NULL OR region = $region) GROUP BY 1, 2 ORDER BY 1
  </query>
</head>
<body>
  <filter-bar />
  <chart source="rev" type="area" x="month" y="revenue" series="region" stacked="true" fmt="currency" />
</body>
</html>
```

Save that as `revenue.app`, run `dot-app dev . --open`, and edit the file for instant WebSocket hot reload with an inline line-number error overlay.

---

## Why Dot Apps vs. Streamlit?

| Capability | Streamlit | Dot Apps (`.app`) |
| --- | --- | --- |
| **Zero-rerun view transforms** | Every widget click re-runs the entire Python script top-to-bottom | Declarative query DAG runs only affected queries in parallel over SSE; `scope="view"` controls (log/linear scale, smoothing, rebase 100, % change) transform data instantly in the browser with **zero server roundtrips** |
| **Shared Malloy semantic layer** | DIY metric glue per script | Native `<query type="malloy">` with parameter binding and bundled MIT `malloy-engine` — define measures once, reuse across every app |
| **5ms warm stripped-env Python sandbox** | App code runs directly in server process with full host env & DB secrets | `<query type="python">` runs in a persistent warm worker pool (~5–90ms updates) with warehouse credentials stripped by default (`--python-env` allowlist), plus optional Linux `bwrap` or `--no-python` |
| **Built-in row-level security** | DIY or paid enterprise tier | Built-in `--auth proxy` and `--auth oidc` map viewer identity to `${user_email}` / `${attr.*}` RLS defaults with per-viewer cache and upload isolation |
| **Single-file declarative HTML diffable in Git** | Imperative Python scripts with boilerplate Matplotlib/Altair/Plotly layout code | Clean, diffable `.app` HTML with 13+ native SVG/Vue charts, hierarchical `group-by` & `pivot` tables, KPI sparklines, and unified light/dark themes |
| **Zero-LLM Dot Cloud lockfile compatibility** | Vibe-coded scripts with no deterministic lock format | 100% file compatibility with Dot Cloud (`.app` + `.app.lock` deterministic offline replay) plus an open coding-agent skill (`skills/dot-app/`) for Cursor, Claude Code, and Codex |

---

## Power-User Viewer Shell & Developer Experience

Every app served by `dot-app hello`, `dot-app dev`, or `dot-app serve` ships with a fast keyboard-first viewer shell:

- **Query Execution Waterfall & Python `stdout` Inspector (`I`)** — inspect live DAG timing across SQL, Malloy, and Python queries, cache hit/miss badges, compiled queries, row counts, and captured Python `stdout`/`stderr`.
- **Command Palette (`⌘K` / `Ctrl+K`)** — jump between apps, toggle layout modes, or run viewer actions without leaving the keyboard.
- **Instant Refresh & Cache Bust (`R` / `C`)** — press `R` to rerun queries or `C` to clear the cache and re-execute fresh.
- **Wide Mode, Share Link & Print/PDF** — expand dashboards edge-to-edge, copy deep-linked URLs preserving active filter state, or export clean print/PDF views.
- **Copy Error for AI** — one-click copy of structured query/parser diagnostics with exact file and line context ready to paste into Cursor, Claude Code, or Codex.
- **Workspace Diagnostics (`dot-app doctor`)** — verify Python, Node.js, `malloy-engine`, `bwrap`, Playwright, `connections.yaml`, and live database connectivity in one command (`--json` supported for CI/bug reports).

---

## Built-in 4-App Showcase (`dot-app hello` / `examples/`)

1. **`01_malloy_revenue.app`** — Literal `<query type="malloy">` over `malloy/sales.malloy`, native Malloy filters, client-side `view-*` controls (`Raw / Rebase 100 / % change`, smoothing slider, Linear/Log scale), KPI sparklines vs. target, and tabbed **Performance Hierarchy** + **Quarterly Pivot** tables with live formulas (`total()`, `rank()`).
2. **`02_sql_duckdb_analytics.app`** — Literal `<query type="raw-sql">` over DuckDB with interactive treemap click-to-drill (`dot.tooltip` + on-demand `dot.query`), gross-margin heatmap, tabs, and inline `{{query.col}}` citations.
3. **`03_interactive_python_simulator.app`** — Interactive ARR simulator with live sliders feeding `<query type="python">`, deterministic `<chart type="plotly">` confidence fan chart (`save_figure`), CSV upload (`<filter type="file">`), and an action trigger (`<button action="save_scenario">` with `set_message` toast).
4. **`04_locked_dot_cloud.app` + `.app.lock`** — Dot Cloud natural-language `.app` replayed deterministically offline via its verified sibling `.app.lock` with zero LLM calls.

---

## Configuration (`connections.yaml` & `malloy-config.json`)

Place `connections.yaml` next to your apps (supports `${ENV_VAR}` and `${ENV_VAR:-default}` interpolation):

```yaml
connections:
  warehouse:
    type: duckdb          # duckdb | postgres | bigquery | snowflake | clickhouse | malloy
    path: data/warehouse.duckdb
    read_only: true
    default: true
  analytics_pg:
    type: postgres
    dsn: ${DATABASE_URL}
  malloy_prod:
    type: malloy
    model_dir: malloy
    config_file: malloy/malloy-config.json
```

Install optional warehouse and auth drivers as needed:

```bash
pip install "dot-apps[postgres,bigquery,snowflake,clickhouse,oidc]"
```

---

## Python Execution Security (3-Tier Policy)

`<query type="python">` runs with a practical, defense-in-depth 3-tier policy (see [SECURITY.md](SECURITY.md) for the full threat model):

1. **Default (`--python-sandbox=subprocess`):** Persistent warm stripped-env worker pool — warehouse credentials (`DATABASE_URL`, `SNOWFLAKE_PASSWORD`, `AWS_SECRET_ACCESS_KEY`, `DOT_APPS_SESSION_SECRET`, etc.) are **never** passed into Python code unless explicitly allowlisted with `--python-env VAR`. Typed filter `params` pass via JSON, DataFrames exchange via Feather/Parquet (with JSON fallback for mixed-type columns) in an isolated per-run temp dir, and hard wall-clock timeouts + RSS recycling apply automatically. Works on macOS, Linux, Windows, Cloud Run, ECS, and Kubernetes.
2. **Hardened multi-team (`--python-sandbox=bwrap`):** Linux Bubblewrap isolation (`--unshare-net`, read-only host FS, writable per-run workdir) for hosting untrusted or multi-team authored apps.
3. **Strict BI (`--no-python`):** Completely disables Python execution for SQL/Malloy-only deployments.

---

## CLI Reference

```bash
# Launch the built-in 4-app showcase immediately
dot-app hello

# Scaffold a new starter workspace (sql | malloy | python)
dot-app init my-apps --template sql

# Check Python, Node/malloy-engine, bwrap, Playwright, and connections.yaml health
dot-app doctor my-apps
dot-app doctor my-apps --json

# Local dev with hot reload + inline error overlay (--open launches your browser)
dot-app dev ./apps --port 8501 --open

# Allowlist specific non-secret env vars into <query type="python"> (repeatable)
dot-app dev ./apps --python-env MY_FEATURE_FLAG --python-env PUBLIC_API_BASE

# Production server with reverse-proxy auth, allowlisted env var & optional Ask Dot handoff
dot-app serve ./apps --host 0.0.0.0 --port 8501 --auth proxy \
  --python-env PUBLIC_API_BASE --dot-url https://app.getdot.ai

# CI validation: parses all .app files, runs SQL EXPLAIN/DESCRIBE, Malloy /compile, Python AST
dot-app validate ./apps --json --strict

# Export snapshot (JSON or headless PDF via Playwright)
dot-app export ./apps/revenue.app -o snapshot.json
dot-app export ./apps/revenue.app -o report.pdf --filter region=EMEA

# Print installed version
dot-app --version
```

---

## Authentication, Row-Level Security & Runtime Environment Variables

| Variable | Mode / Scope | Description |
| --- | --- | --- |
| `DOT_APPS_AUTH` | Auth (`none` \| `proxy` \| `oidc`) | Selects authentication mode for `dot-app serve` (default `none`). |
| `DOT_APPS_AUTH_EMAIL_HEADER` | `proxy` auth | Request header supplying the authenticated user's email (default `X-Forwarded-Email`; also falls back to `Cf-Access-Authenticated-User-Email` and `X-Goog-Authenticated-User-Email`). |
| `DOT_APPS_AUTH_GROUPS_HEADER` | `proxy` auth | Request header supplying comma-separated groups (default `X-Forwarded-Groups`). |
| `DOT_APPS_AUTH_ATTR_PREFIX` | `proxy` auth | Header prefix mapped into `${attr.<name>}` RLS attributes (default `X-Forwarded-Attr-`). |
| `DOT_APPS_OIDC_ISSUER` | `oidc` auth | OIDC discovery issuer URL (e.g. `https://accounts.google.com`). Requires `pip install "dot-apps[oidc]"`. |
| `DOT_APPS_OIDC_CLIENT_ID` | `oidc` auth | OAuth2 / OIDC client ID. |
| `DOT_APPS_OIDC_CLIENT_SECRET` | `oidc` auth | OAuth2 / OIDC client secret. |
| `DOT_APPS_SESSION_SECRET` | `oidc` auth | Secret key used to sign OIDC session cookies (required when `DOT_APPS_AUTH=oidc`). |
| `DOT_APPS_DEV_USER_EMAIL` | Local RLS (`none` auth) | Simulates `${user_email}` locally without a reverse proxy or OIDC provider. |
| `DOT_APPS_DEV_ATTR_*` | Local RLS (`none` auth) | Simulates `${attr.<name>}` locally (e.g. `DOT_APPS_DEV_ATTR_REGION=EMEA` sets `${attr.region}`; comma-separated values become lists). |
| `DOT_APPS_PYTHON_SANDBOX` | Runtime | Default Python sandbox mode for `dot-app serve` (`subprocess` \| `bwrap` \| `disabled`). |
| `DOT_APPS_CACHE_DIR` | Runtime | Directory for persistent on-disk query cache and per-viewer state (defaults to `<apps_root>/.dot-apps-cache`). |
| `MALLOY_ENGINE_URL` | Malloy | External Malloy engine base URL (when omitted, `dot-apps` auto-spawns its bundled local `malloy-engine`). |
| `MALLOY_ENGINE_TOKEN` | Malloy | Shared secret sent in `X-Engine-Token` when connecting to a remote/non-loopback `malloy-engine`. |
| `DATABASE_URL` | Connections | Standard Postgres DSN referenced as `${DATABASE_URL}` in `connections.yaml`, `malloy-config.json`, and `docker-compose.yml`. |

---

## Self-Hosting & Deployment

### Docker & Docker Compose

```dockerfile
FROM ghcr.io/snowboard-software/dot-apps:latest
COPY ./apps /workspace/apps
COPY ./connections.yaml /workspace/apps/connections.yaml
```

Or run the included compose stack locally:

```bash
docker compose up --build
```

### Google Cloud Run

```bash
gcloud run deploy dot-apps \
  --image ghcr.io/snowboard-software/dot-apps:latest \
  --port 8501 \
  --set-env-vars DOT_APPS_AUTH=proxy \
  --no-allow-unauthenticated
```

Pair Cloud Run with **GCP Identity-Aware Proxy (IAP)** or an authenticating load balancer; Dot Apps automatically reads `X-Goog-Authenticated-User-Email` in `--auth proxy` mode.

### Reverse Proxy (`--auth proxy`)

When deploying behind **Cloudflare Access**, **GCP IAP**, **OAuth2-Proxy**, or **Pomerium**:

1. Set `DOT_APPS_AUTH=proxy` (or pass `--auth proxy`).
2. Ensure your proxy **strips and overwrites** client-supplied `X-Forwarded-Email`, `X-Forwarded-Groups`, `X-Forwarded-Attr-*`, `Cf-Access-Authenticated-User-Email`, and `X-Goog-Authenticated-User-Email` headers.
3. Keep `dot-app serve` on a private network interface unreachable from the public internet. See [SECURITY.md](SECURITY.md) for details.

---

## Embedding `@getdot/app-components`

Use the standalone Vue 3 component package in any web portal:

```js
import { DotApp } from "@getdot/app-components";
import "@getdot/app-components/style.css";
```

---

## IDE & Coding-Agent Tooling

- **Coding-Agent Skill (`skills/dot-app/`):** Point Claude Code, Cursor, Codex, or Antigravity at [skills/dot-app/SKILL.md](skills/dot-app/SKILL.md) to author zero-LLM `.app` dashboards locally.
- **VS Code / Cursor Extension (`vscode-extension/`):** Syntax highlighting for `.app` files with embedded SQL, Malloy, Python, JSON, CSS, and JS grammars plus authoring snippets.

---

## Community, Security & License

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, test suites, and PR guidelines.
- **Security:** See [SECURITY.md](SECURITY.md) for vulnerability reporting and security boundaries.
- **Changelog:** See [CHANGELOG.md](CHANGELOG.md) for release history.
- **License:** MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
