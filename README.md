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
1. **`01_malloy_revenue.app`** — Literal `<query type="malloy">` over `malloy/sales.malloy`, native Malloy filters, client-side `view-*` controls (`Raw / Rebase 100 / % change`, smoothing slider, Linear/Log scale), KPI sparklines vs. target, and hierarchical table with formulas.
2. **`02_sql_duckdb_analytics.app`** — Literal `<query type="raw-sql">` over DuckDB with treemap, heatmap, tabs, inline `{{query.col}}` citations, and on-demand drill-down queries.
3. **`03_interactive_python_simulator.app`** — Streamlit-style ARR simulator with live sliders feeding `<query type="python">`, deterministic `<chart type="plotly">` confidence fan chart (`save_figure`), CSV upload (`<filter type="file">`), and an action trigger (`<button action="save_scenario">`).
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

1. **Default (`--python-sandbox=subprocess`):** Child Python subprocess with **stripped environment** — warehouse credentials (`DATABASE_URL`, `SNOWFLAKE_PASSWORD`, `AWS_SECRET_ACCESS_KEY`, etc.) are **never** passed into Python code. Typed filter `params` pass via JSON, DataFrames exchange via Parquet in a per-run temp dir, and CPU/memory/timeout limits apply automatically. Works on macOS, Linux, Windows, Cloud Run, ECS, and Kubernetes.
2. **Hardened multi-team (`--python-sandbox=bwrap`):** Linux Bubblewrap isolation (`--unshare-net`, read-only host FS) for hosting untrusted or multi-team authored apps.
3. **Strict BI (`--no-python`):** Completely disables Python execution for SQL/Malloy-only deployments.

---

## CLI Reference

```bash
# Local dev with hot reload + inline error overlay
dot-app dev ./apps --port 8501

# Production server with reverse-proxy auth & optional Ask Dot handoff
dot-app serve ./apps --host 0.0.0.0 --port 8501 --auth proxy --dot-url https://app.getdot.ai

# CI validation: parses all .app files, runs SQL EXPLAIN, Malloy /compile, Python AST
dot-app validate ./apps --json

# Export snapshot (JSON or headless PDF via Playwright)
dot-app export ./apps/revenue.app -o snapshot.json
dot-app export ./apps/revenue.app -o report.pdf --filter region=EMEA
```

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

MIT — see [LICENSE](LICENSE).
