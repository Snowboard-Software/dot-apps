# Dot Apps (`dot-apps`)

[![CI](https://github.com/Snowboard-Software/dot-apps/actions/workflows/ci.yml/badge.svg)](https://github.com/Snowboard-Software/dot-apps/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776ab.svg)](https://www.python.org/)
[![Node 20+ (optional for Malloy)](https://img.shields.io/badge/node-20%2B%20optional%20for%20Malloy-339933.svg)](https://nodejs.org/)

### Built in SQL, Malloy & Python. Made for people, agents, and BI teams.

**Dot Apps** is an open-source, self-hostable runtime and native component kit for declarative `.app` files. Combine live **SQL**, shared **Malloy** semantic models, and interactive **Python** (`pandas`, `plotly`, sliders, file uploads, actions) with native BI charts, hierarchical & pivot tables, and KPI sparklines in single Git-diffable HTML files — with **zero LLM tokens required**.

[Quickstart](#quickstart) · [Built for Coding Agents](#built-for-coding-agents) · [Why Dot Apps vs. Streamlit?](#why-dot-apps-vs-streamlit) · [Dot Cloud Bridge](#seamless-bridge-with-dot-cloud) · [Self-Hosting](#self-hosting--deployment)

![Malloy Revenue Pulse running in Dot Apps](docs/screenshots/malloy_revenue_light.png)

---

## What teams build with Dot Apps

![Dot Apps 6-App Showcase Gallery](docs/screenshots/gallery_home.png)

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/malloy_revenue_light.png" alt="Malloy Revenue Pulse dashboard" /><br />
      <strong>SEMANTIC BI DASHBOARDS</strong><br />
      Shared <code>malloy/sales.malloy</code> metrics, KPI sparklines vs. target, zero-rerun client-side view transforms (<code>Rebase 100</code>, smoothing, log scale), and hierarchical pivot tables.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/python_simulator_dark.png" alt="ARR Growth Simulator in Dark Mode" /><br />
      <strong>INTERACTIVE PYTHON SIMULATORS</strong><br />
      Live sliders, CSV overrides, Plotly confidence fan charts, and action buttons powered by a persistent ~5ms warm stripped-env Python worker pool in Light or Dark mode.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/duckdb_explorer_light.png" alt="DuckDB SQL Explorer with Treemap and Heatmap" /><br />
      <strong>SQL EXPLORERS &amp; DRILL-DOWNS</strong><br />
      Direct DuckDB, Postgres, Snowflake, BigQuery, or ClickHouse SQL with click-to-drill treemaps, zero-JS <code>click-filter</code> heatmaps, tabs, and live <code>{{query.col | fmt}}</code> citations.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/executive_board_memo.png" alt="Executive Board Memo with Markdown and Formatted Citations" /><br />
      <strong>NARRATIVE BOARD MEMOS</strong><br />
      Evidence-style <code>&lt;md&gt;</code> executive memos with clickable formatted inline citations (<code>{{headline.total_revenue | currency_compact}}</code>), reusable <code>src=</code> SQL files, and weighted margin scorecards.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/launch_control_slideshow.png" alt="Launch Control Interactive Slideshow Deck" /><br />
      <strong>INTERACTIVE SLIDESHOW DECKS</strong><br />
      Multi-slide executive decks with keyboard arrow navigation, external Python scoring scripts, readiness gauges, conditional <code>&lt;if&gt;</code> blocker alerts, and action triggers.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/query_inspector.png" alt="Query Execution Waterfall Inspector" /><br />
      <strong>TRANSPARENT QUERY INSPECTOR</strong><br />
      Press <code>I</code> on any app to inspect the live DAG waterfall, compiled Malloy, generated Warehouse SQL, cache status, and captured Python <code>stdout</code>.
    </td>
  </tr>
</table>

---

## Quickstart

Try the bundled 6-app showcase gallery immediately — no clone, warehouse, or API keys required:

```bash
# Launch the 6-app gallery showcase in one command
uvx dot-apps hello

# Or install with pip
pip install dot-apps
dot-app hello

# Copy any single showcase example into your project
dot-app examples
dot-app examples executive_board_memo --dir ./my-apps

# Scaffold your own project (sql | malloy | python) + install coding-agent skill & CI
dot-app init my-apps --template sql --with-skill --ci
dot-app dev my-apps --open
```

> **Note:** SQL, Python, Plotly, Narrative, Deck, and Lockfile apps work immediately from `pip install dot-apps`, while literal `<query type="malloy">` uses Node 20+ with `packages/malloy-engine` (pre-bundled in the Docker image and source checkout, or configured via `DOT_APPS_MALLOY_ENGINE_DIR` / `MALLOY_ENGINE_URL`).

### Understand `.app` syntax in 5 seconds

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

**Ergonomic `.app` language features built in:**
- **One-line themes:** `<theme preset="editorial | executive | vivid | stark | mono"/>` (with per-attribute overrides).
- **Reusable query files:** `<query name="rev" type="raw-sql" src="queries/revenue.sql"/>` (also supports `.py` and `.malloy` with automatic hot reload).
- **Narrative Markdown + formatted citations:** `<md>Revenue reached **{{rev.total | currency}}** ({{rev.margin | percent_ratio}} margin).</md>` with click-to-lineage modals.
- **Zero-JS cross-filtering:** Add `click-filter="region"` (or `click-filter="region:col"`) to any `<chart>` or `<data-table>` to filter the entire app on click.

---

## Built for Coding Agents

Whether a human analyst writes an app by hand or Claude Code, Codex, Cursor, or Antigravity maintains a whole suite of `.app` dashboards, Dot Apps gives agents a tight, browserless feedback loop:

- **Install the bundled skill (`dot-app skills`):** Installs the version-matched `dot-app` skill directly into `.agents/skills/dot-app/` (or `.claude/skills/dot-app/` with `--claude`) so any coding agent knows the full `.app` grammar, Malloy parameter binding, Python I/O helpers, and verification commands out of the box.
- **Execute & inspect from the terminal (`dot-app run`):** Run any app, single query, on-demand drill-down, or action trigger directly in the shell with `--filter k=v` and `--json` output — no browser required.
- **Full DAG CI validation with blind-agent diagnostics (`dot-app validate --execute`):** Statically checks HTML syntax, filter/button/`click-filter`/`{{query.col | fmt}}` references, SQL `EXPLAIN`/`DESCRIBE`, Malloy compilation, and Python AST — with structured codes (`ERR-CHART-TYPE`, `ERR-COLUMN-NOT-FOUND`, `WARN-EMPTY-RESULT`, `WARN-COLUMN-ALL-NULL`) and fuzzy *"Did you mean?"* suggestions so agents can self-heal without opening a browser.
- **Day-2 maintenance & PR CI (`dot-app impact`, `dot-app search`, `dot-app init ci`):** Trace every app, chart, KPI, table, and `.malloy` model referencing a column before renaming it, search across a workspace, or scaffold a GitHub Actions PR check in one command.
- **One-click `Copy error for AI`:** Every error card and Query Inspector failure formats the exact file path, line number, query, and traceback ready to paste into your agent.

```bash
# Install the coding-agent skill into your repo
dot-app skills

# Validate every app statically AND execute its DAG (with fuzzy column & data-quality checks)
dot-app validate --execute ./apps

# Test a single query or action trigger with live filters as JSON
dot-app run ./apps/revenue.app --query monthly_revenue --filter region=EMEA --json

# Trace every app & Malloy model referencing a metric before renaming it
dot-app impact total_revenue ./apps
```

---

## Transparent Execution & Power-User Shell

Every app served by `dot-app hello`, `dot-app dev`, or `dot-app serve` ships with a keyboard-first viewer shell (`⌘K` Command Palette, `I` Query Inspector, `R` rerun, `C` clear cache, `/` search, `?` shortcuts, Wide mode, Share Link with filter state, and clean Print/PDF):

![Query Execution Inspector showing compiled Malloy and generated Warehouse SQL](docs/screenshots/query_inspector.png)

Press **`I`** (or click the telemetry pill in the header) to inspect the live DAG waterfall across SQL, Malloy, and Python queries, cache hit/miss status, compiled Malloy, generated Warehouse SQL, row counts, and captured Python `stdout`/`stderr`.

---

## Why Dot Apps vs. Streamlit?

| Capability | Streamlit | Dot Apps (`.app`) |
| --- | --- | --- |
| **Execution model & view transforms** | Every widget interaction re-runs the entire Python script top-to-bottom | Declarative query DAG runs only affected queries in parallel over SSE; `scope="view"` controls (log/linear scale, smoothing, rebase 100, % change) transform data instantly in the browser with **zero server roundtrips** |
| **Shared semantic layer** | DIY SQL strings & metric glue duplicated across scripts | Native `<query type="malloy">` with parameter binding and bundled `malloy-engine` — define business logic once in `.malloy`, reuse across every app and Dot Cloud |
| **Python security boundary** | App code executes inside the web server process with full host env & DB secrets | `<query type="python">` runs in a persistent warm worker pool (~5–90ms updates) with warehouse credentials stripped by default (`--python-env` allowlist), plus optional Linux `bwrap` isolation or `--no-python` |
| **Row-level security & auth** | DIY or commercial enterprise tier | Built-in `--auth proxy` (Cloudflare Access, GCP IAP, OAuth2-Proxy) and `--auth oidc` map viewer identity to server-enforced `${user_email}` / `${attr.*}` filters (locked by default unless marked `editable="true"`). Viewer-bound values are pinned server-side on every query and option source that references them (synthesized dropdowns fail closed if enforced scope cannot be applied), with per-viewer cache and upload isolation; query authors must reference those filters in their SQL/Malloy `WHERE` clauses (or pair with warehouse-level RLS). |
| **Authoring & diffability** | Imperative Python scripts with boilerplate chart layout code | Clean single-file declarative HTML diffable in Git, with 13+ native SVG/Vue charts, hierarchical `group-by` & `pivot` tables, KPI sparklines, and unified light/dark themes |
| **Lockfiles & AI handoff** | No deterministic lock format for AI-generated reports | Full `.app` + `.app.lock` deterministic offline replay (`dot-app lock`) + context-aware **Ask Dot** handoff |
| **Open-source contributions** | External PRs currently paused upstream | **Apache 2.0 licensed** and open to community issues and pull requests |

---

## Seamless Bridge with Dot Cloud

Dot Apps is built from the same `.app` format and `@malloydata/malloy` semantic runtime as [Dot](https://getdot.ai), letting teams move smoothly between self-hosted Git workflows and Dot Cloud without vendor lock-in:

- **Zero-LLM deterministic replay (`.app.lock`):** Export any natural-language `.app` + `.app.lock` from Dot Cloud and self-host it offline with zero LLM tokens. Manage lockfiles cleanly from the CLI:
  ```bash
  dot-app lock status ./apps                     # Inspect SHA-256 digests & staleness
  dot-app lock bless ./apps/report.app           # Re-sign after editing compiled SQL/Malloy
  dot-app lock eject ./apps/report.app           # Promote locked queries to literal SQL/Malloy
  ```
- **Context-aware `Ask Dot` handoff:** Pass `--dot-url https://app.getdot.ai` to `dot-app dev` or `dot-app serve`. Clicking **Ask Dot** opens Dot prefilled (`/new?p=...`) with the current app name, file path, and active filter selections so business users can ask ad-hoc follow-up questions immediately.
- **Dot Cloud portability check (`dot-app validate --dot-cloud`):** Before syncing a locally-authored app back into Dot Cloud, run `dot-app validate --dot-cloud ./apps` to flag standalone-only extensions (such as `<chart type="plotly">`, `<filter type="file">`, `trigger="action"` buttons, or literal `type="malloy"` blocks).
- **Shared assets & nested workspaces:** Sibling `{app_stem}.assets/` directories match Dot Cloud's asset convention, and `connections.yaml` / DuckDB paths resolve automatically across arbitrarily nested multi-app folders.

---

## Built-in 6-App Showcase Gallery (`dot-app hello` / `examples/`)

1. **`01_malloy_revenue.app`** (`BI & Semantic`) — Literal `<query type="malloy">` over `malloy/sales.malloy`, native Malloy filters, client-side `view-*` controls (`Raw / Rebase 100 / % change`, smoothing slider, Linear/Log scale), KPI sparklines vs. target, and tabbed **Performance Hierarchy** + **Quarterly Pivot** tables with live formulas (`total()`, `rank()`).
2. **`02_sql_duckdb_analytics.app`** (`SQL & Exploration`) — Literal `<query type="raw-sql">` over DuckDB with interactive treemap click-to-drill (`dot.tooltip` + on-demand `dot.query`), zero-JS `click-filter` gross-margin heatmap & product table, tabs, and formatted `{{query.col | currency_whole}}` citations.
3. **`03_interactive_python_simulator.app`** (`Python & Simulation`) — Interactive ARR simulator with live sliders feeding `<query type="python">`, deterministic `<chart type="plotly">` confidence fan chart (`save_figure`), CSV upload (`<filter type="file">`), and an action trigger (`<button action="save_scenario">` with `set_message` toast).
4. **`04_locked_dot_cloud.app` + `.app.lock`** (`Dot Cloud Lockfile`) — Dot Cloud natural-language `.app` replayed deterministically offline via its verified sibling `.app.lock` with zero LLM calls.
5. **`05_executive_board_memo.app`** (`Narrative & Memo`) — Evidence-style `<md>` narrative brief with live formatted citations (`currency_compact`, `percent_ratio`, `integer`), reusable external SQL (`src="queries/segment_quarter_matrix.sql"`), `<theme preset="executive"/>`, click-filtering heatmap, and weighted-margin scorecard.
6. **`06_launch_control_slideshow.app`** (`Interactive Deck`) — Multi-slide executive launch deck with pill/arrow-key navigation, external Python scoring (`src="scripts/readiness_score.py"`), `<chart type="gauge">`, `<if>` conditional blocker alerts, and action trigger.

Migrate legacy Dot Cloud `.app` files containing `<chart request="..."/>` into zero-LLM declarative apps automatically:

```bash
dot-app migrate ./apps/legacy.app --dry-run
dot-app migrate ./apps/legacy.app --write --artifacts-dir ./artifacts
```

---

## Configuration (`connections.yaml` & `malloy-config.json`)

Place `connections.yaml` at your workspace root (walked automatically from any nested app directory; supports `${ENV_VAR}` and `${ENV_VAR:-default}` interpolation):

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
# Launch the built-in 6-app showcase gallery immediately
dot-app hello

# Scaffold a new starter workspace (sql | malloy | python), coding-agent skill, or GitHub Actions CI
dot-app init my-apps --template sql --with-skill
dot-app init ci ./apps

# Install the version-matched coding-agent skill (.agents/skills/dot-app or --claude)
dot-app skills
dot-app skills ./my-apps --claude

# Check Python, Node/malloy-engine, Malloy env secrets, bwrap, Playwright, and connections.yaml
dot-app doctor my-apps
dot-app doctor my-apps --json

# Local dev with hot reload + inline error overlay (--open launches your browser)
dot-app dev ./apps --port 8501 --open

# Execute an app or single query directly in the terminal (great for coding agents & scripts)
dot-app run ./apps/revenue.app --filter region=EMEA --rows 10
dot-app run ./apps/revenue.app --query monthly_revenue --json

# CI validation: static parse/SQL/Malloy/Python AST, live DAG execution, or Dot Cloud parity lint
dot-app validate ./apps --json --strict
dot-app validate --execute ./apps
dot-app validate --dot-cloud ./apps

# Trace column/measure impact across apps + .malloy models, or search across a workspace
dot-app impact total_revenue ./apps
dot-app search margin ./apps

# Inspect, re-sign, or eject Dot Cloud .app.lock files
dot-app lock status ./apps
dot-app lock bless ./apps/04_locked_dot_cloud.app --sync-request
dot-app lock eject ./apps/04_locked_dot_cloud.app --remove-lock

# Production server with reverse-proxy auth, allowlisted env vars & context-aware Ask Dot handoff
dot-app serve ./apps --host 0.0.0.0 --port 8501 --auth proxy \
  --python-env PUBLIC_API_BASE --dot-url https://app.getdot.ai

# Export a self-contained offline HTML report, JSON snapshot, or headless PDF
dot-app export ./apps/revenue.app -o report.html --filter region=EMEA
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

- **Coding-Agent Skill (`dot-app skills` / `skills/dot-app/`):** Run `dot-app skills` or point Claude Code, Cursor, Codex, or Antigravity at [skills/dot-app/SKILL.md](skills/dot-app/SKILL.md) to author and validate zero-LLM `.app` dashboards locally.
- **VS Code / Cursor Extension (`vscode-extension/`):** Syntax highlighting for `.app` files with embedded SQL, Malloy, Python, JSON, CSS, and JS grammars plus authoring snippets.

---

## Community, Security & License

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, test suites, and PR guidelines.
- **Security:** See [SECURITY.md](SECURITY.md) for vulnerability reporting and security boundaries.
- **Changelog:** See [CHANGELOG.md](CHANGELOG.md) for release history.
- **License:** Apache 2.0 — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
