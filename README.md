# Dot Apps (`dot-apps`)

> **Open-source, self-hostable interactive data application runtime for `.app` files.**
> Combine declarative BI components (13+ native charts, hierarchical & pivot tables, KPI sparklines, rich filters), literal **SQL**, literal **Malloy** semantic models, and interactive **Python** (`pandas`, `plotly`, sliders, file uploads, action buttons) — with **zero LLM tokens required**.

---

## Why Dot Apps vs. Streamlit?

| Capability | Streamlit | Dot Apps (`.app`) |
|---|---|---|
| **Execution model** | Re-runs entire Python script top-to-bottom on every click | Declarative query DAG — runs only affected queries in parallel, streams via SSE, caches per query |
| **BI Charts & Themes** | Manual Matplotlib/Altair/Plotly boilerplate | 13+ native SVG/Vue charts (`bar`, `line`, `area`, `combo`, `pie`/`donut`, `scatter`, `bubble`, `heatmap`, `waterfall`, `treemap`, `facet`, `kpi` sparklines/targets, `gauge`) + unified light/dark themes |
| **Tables & Pivots** | Flat `st.dataframe` | Native flat, `group-by` hierarchy, and multi-level `pivot` tables with subtotals, grand totals, client-side formulas (`total()`, `rank()`), search, and CSV export |
| **Semantic Layer** | DIY glue | Native **Malloy** (`<query type="malloy">`) with parameter binding + bundled MIT `malloy-engine` |
| **Interactive Python** | First-class | `<query type="python" uses="...">` with typed `params`, upstream DataFrames (`load_df`), deterministic Plotly figures (`save_figure`), file uploads (`<filter type="file">`), and `<button action="...">` |
| **Auth & Row-Level Security** | DIY / paid cloud | Built-in reverse-proxy headers (`X-Forwarded-Email`, `X-Forwarded-Attr-*`) and OIDC mapped directly to `${user_email}` / `${attr.*}` RLS defaults + per-viewer cache isolation |
| **AI Authoring & Dot Cloud** | Vibe-coded scripts | Ships with an open coding-agent skill (`skills/dot-app/`) for Cursor/Claude Code/Codex, and 100% file compatibility with Dot Cloud (`.app` + `.app.lock`) |

---

## Quickstart

```bash
pip install dot-apps
dot-app dev ./examples
```

Open [http://127.0.0.1:8501](http://127.0.0.1:8501). Edit any `.app`, `.malloy`, or `.sql` file for instant WebSocket hot reload and an inline line-number error overlay.

### Example Gallery Included in `examples/`
1. **`01_malloy_revenue.app`** — Literal `<query type="malloy">` over `malloy/sales.malloy`, native Malloy filters, client-side `view-*` controls (`Raw / Rebase 100 / % change`, smoothing slider, Linear/Log scale), KPI sparklines vs. target, and tabbed **Performance Hierarchy** + **Quarterly Pivot** tables with live formulas.
2. **`02_sql_duckdb_analytics.app`** — Literal `<query type="raw-sql">` over DuckDB with interactive treemap click-to-drill (`dot.tooltip` + on-demand `dot.query`), gross-margin heatmap, tabs, and inline `{{query.col}}` citations.
3. **`03_interactive_python_simulator.app`** — Streamlit-style ARR simulator with live sliders feeding `<query type="python">`, deterministic `<chart type="plotly">` confidence fan chart (`save_figure`), CSV upload (`<filter type="file">`), and an action trigger (`<button action="save_scenario">` with `set_message` toast).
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

Install optional warehouse drivers as needed:
```bash
pip install "dot-apps[postgres,bigquery,snowflake,clickhouse,oidc]"
```

---

## Python Execution Security (3-Tier Policy)

`<query type="python">` runs with a practical, secure 3-tier policy:

1. **Default (`--python-sandbox=subprocess`):** Persistent warm stripped-env worker pool — warehouse credentials (`DATABASE_URL`, `SNOWFLAKE_PASSWORD`, `AWS_SECRET_ACCESS_KEY`, etc.) are **never** passed into Python code unless explicitly allowlisted with `--python-env VAR`. Typed filter `params` pass via JSON, DataFrames exchange via Feather/Parquet (with JSON fallback for mixed-type columns) in an isolated per-run temp dir, and hard wall-clock timeouts + RSS recycling apply automatically. Works on macOS, Linux, Windows, Cloud Run, ECS, and Kubernetes.
2. **Hardened multi-team (`--python-sandbox=bwrap`):** Linux Bubblewrap isolation (`--unshare-net`, read-only host FS) for hosting untrusted or multi-team authored apps.
3. **Strict BI (`--no-python`):** Completely disables Python execution for SQL/Malloy-only deployments.

---

## CLI Reference

```bash
# Print installed dot-apps version
dot-app --version

# Scaffold a new starter workspace (connections.yaml + example app)
dot-app init ./my-apps

# Check environment, Node/malloy-engine, connections.yaml, and workspace readiness
dot-app doctor ./my-apps

# Local dev with hot reload + inline error overlay (--open launches your browser)
dot-app dev ./apps --port 8501 --open

# Allowlist specific env vars into <query type="python"> (repeatable; secrets stay stripped by default)
dot-app dev ./apps --python-env MY_FEATURE_FLAG --python-env PUBLIC_API_BASE

# Production server with reverse-proxy auth, allowlisted Python env var & optional Ask Dot handoff
dot-app serve ./apps --host 0.0.0.0 --port 8501 --auth proxy \
  --python-env PUBLIC_API_BASE --dot-url https://app.getdot.ai

# CI validation: parses all .app files, runs SQL EXPLAIN, Malloy /compile, Python AST
dot-app validate ./apps --json

# Export snapshot (JSON or headless PDF via Playwright)
dot-app export ./apps/revenue.app -o snapshot.json
dot-app export ./apps/revenue.app -o report.pdf --filter region=EMEA
```

---

## Authentication, Row-Level Security & Runtime Environment Variables

| Variable | Mode / Scope | Description |
|---|---|---|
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
| `DOT_APPS_CACHE_DIR` | Runtime | Directory for persistent on-disk query cache and per-viewer state (defaults to `<apps_root>/.dot-apps-cache`). |
| `MALLOY_ENGINE_URL` | Malloy | External Malloy engine base URL (when omitted, `dot-apps` auto-spawns its bundled local `malloy-engine`). |
| `MALLOY_ENGINE_TOKEN` | Malloy | Shared secret sent in `X-Engine-Token` when connecting to a remote/non-loopback `malloy-engine`. |
| `DATABASE_URL` | Connections | Standard Postgres DSN referenced as `${DATABASE_URL}` in `connections.yaml`, `malloy-config.json`, and `docker-compose.yml`. |

---

## Self-Hosting with Docker

```dockerfile
FROM ghcr.io/snowboard-software/dot-apps:latest
COPY ./apps /workspace/apps
COPY ./connections.yaml /workspace/apps/connections.yaml
```

Or run the included compose stack:
```bash
docker compose up --build
```

---

## Embedding `@getdot/app-components`

Use the standalone Vue 3 component package in any portal:

```js
import { DotApp } from "@getdot/app-components";
import "@getdot/app-components/style.css";
```

---

## IDE & Coding-Agent Tooling

- **Coding-Agent Skill (`skills/dot-app/`):** Point Claude Code, Cursor, Codex, or Antigravity at `skills/dot-app/SKILL.md` to author zero-LLM `.app` dashboards locally.
- **VS Code / Cursor Extension (`vscode-extension/`):** Syntax highlighting for `.app` files with embedded SQL, Malloy, Python, JSON, CSS, and JS grammars plus authoring snippets.

---

## License

MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
