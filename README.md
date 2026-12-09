# Dot Apps (`dot-apps`)

[![CI](https://github.com/Snowboard-Software/dot-apps/actions/workflows/ci.yml/badge.svg)](https://github.com/Snowboard-Software/dot-apps/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776ab.svg)](https://www.python.org/)
[![Node 20+ (optional for Malloy)](https://img.shields.io/badge/node-20%2B%20optional%20for%20Malloy-339933.svg)](https://nodejs.org/)

### Built in SQL, Malloy & Python. Made for people, agents, and BI teams.

Open-source, self-hostable runtime for declarative `.app` files — combine live **SQL**, shared **Malloy** semantic models, and sandboxed **Python** (`pandas`, `plotly`, sliders, uploads, actions) with native BI charts, pivot tables, and narrative `<md>` in single Git-diffable HTML files, with **zero LLM tokens required**.

[Quickstart](#quickstart) · [Showcase](#6-app-showcase-gallery) · [Comparison & Benchmark](#why-dot-apps-vs-streamlit--evidence) · [Coding Agents](#built-for-coding-agents) · [Dot Cloud Bridge](#seamless-bridge-with-dot-cloud) · [Docs](#documentation)

![Malloy Revenue Pulse running in Dot Apps](docs/screenshots/malloy_revenue_light.png)

---

## Quickstart

Launch the bundled 6-app showcase, scaffold your own workspace, develop with hot reload, or export a static site in 4 commands:

```bash
uvx dot-apps hello                  # Try the 6-app showcase gallery (or: pip install dot-apps && dot-app hello)
dot-app init my-apps --with-skill   # Scaffold a starter workspace + coding-agent skill
dot-app dev my-apps --open          # Local dev server with WebSocket hot reload & error overlay
dot-app export ./my-apps -o ./site  # Build a zero-backend static site for GitHub Pages / Netlify
```

> SQL, Python, Plotly, Narrative, Deck, and Lockfile apps work out of the box from `pip install dot-apps`; literal `<query type="malloy">` uses Node 20+ with `malloy-engine` (pre-bundled in Docker and source checkouts).

### A complete `.app` in 12 lines

```html
<!doctype html>
<head>
  <title>Revenue Pulse</title>
  <theme preset="executive" />
  <filter name="region" type="select" options="EMEA, US, APAC" />
  <query name="rev" type="raw-sql">SELECT month, region, SUM(revenue) AS revenue FROM read_csv_auto('sales.csv')
    WHERE ($region IS NULL OR region = $region) GROUP BY 1, 2 ORDER BY 1</query>
</head><body>
  <filter-bar />
  <md>Booked revenue: **{{rev.revenue | currency_compact}}** — click any series to cross-filter.</md>
  <chart source="rev" type="area" x="month" y="revenue" series="region" stacked="true" click-filter="region" fmt="currency" />
</body>
```

Save as `revenue.app` and run `dot-app dev . --open` for instant hot reload. Built-in authoring ergonomics include:

- **One-line themes & shared defaults:** Style apps with `<theme preset="editorial | executive | vivid | stark | mono" />` or share `<theme>` and `<filter>` declarations workspace-wide via `_defaults.app`.
- **Reusable query files:** Extract SQL, Malloy, or Python into external files with `<query src="queries/revenue.sql" />` (hot-reloaded automatically).
- **Narrative `<md>` + zero-JS cross-filtering:** Embed live formatted citations (`{{rev.total | currency_compact}}`) with click-to-lineage modals and add `click-filter="region"` to any `<chart>` or `<data-table>`.
- **Quiet source & SQL inspection:** Inspect `.app` source and compiled SQL on demand from the app title menu without cluttering the canvas — see the [Authoring Guide](docs/authoring.md).

---

## 6-App Showcase Gallery

Run `uvx dot-apps hello` to explore all six apps live, or copy any single app into your project with `dot-app examples <slug> --dir ./my-apps`:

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
      Live sliders, CSV uploads, Plotly confidence fan charts, and action triggers powered by a warm ~5ms stripped-env Python worker pool in Light or Dark mode.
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
      Evidence-style <code>&lt;md&gt;</code> executive memos with clickable formatted citations (<code>{{headline.total_revenue | currency_compact}}</code>), reusable <code>src=</code> SQL files, and margin scorecards.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/launch_control_slideshow.png" alt="Launch Control Interactive Slideshow Deck" /><br />
      <strong>INTERACTIVE SLIDESHOW DECKS</strong><br />
      Multi-slide executive decks with keyboard navigation, external Python scoring scripts, readiness gauges, conditional <code>&lt;if&gt;</code> blocker alerts, and action buttons.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/locked_dot_cloud.png" alt="Locked Dot Cloud Report replayed offline via .app.lock" /><br />
      <strong>LOCKED DOT CLOUD REPORTS</strong><br />
      Export any Dot Cloud <code>.app</code> + <code>.app.lock</code> report and self-host deterministic SQL replay offline with zero LLM tokens and full SHA-256 verification.
    </td>
  </tr>
</table>

---

## Why Dot Apps vs. Streamlit & Evidence

| Capability | Streamlit | Evidence | Dot Apps (`.app`) |
| --- | --- | --- | --- |
| **Execution & view transforms** | Re-runs full Python script top-to-bottom on every click | Static build-time SQL snapshots (no live warehouse queries) | Parallel SSE query DAG + instant zero-rerun client-side `scope="view"` controls **and** static site export |
| **Languages & semantic layer** | Python only; DIY SQL strings & metric glue | SQL + Markdown only; no Python or Malloy | Literal **SQL**, native **Malloy** semantic models, and warm **Python** (`pandas`/`plotly`/actions) in one file |
| **Python security boundary** | Runs in web server process with host env & DB secrets | N/A | 3-tier policy: stripped-env warm pool (`--python-env` allowlist), Linux `bwrap`, or `--no-python` |
| **Auth & Row-Level Security** | DIY or commercial tier | Static output (no per-viewer RLS) | Built-in `--auth proxy` (Cloudflare Access, GCP IAP, OAuth2-Proxy) & `--auth oidc` with server-pinned `${user_email}` / `${attr.*}` RLS |
| **Authoring & Git diffability** | Imperative Python + layout boilerplate | Multi-file SvelteKit project + Node build chain | Single declarative HTML file with `<theme preset>`, `<md>` citations, 13+ native charts, pivot tables, and `_defaults.app` |
| **AI agent loop & license** | Browser-centric; upstream external PRs paused | Static build checks | Bundled agent skill, `validate --execute`, `run --json`, `.app.lock` replay — **Apache 2.0** |

### Reproducible Benchmark (`agent-bi-bench`)

Measured locally on the same 5-task executive BI suite over DuckDB (`1,152` rows) in Playwright Chromium (5 trials, median) and headless CI ([full methodology & `results.json`](benchmarks/agent-bi-bench/README.md)):

![Dot Apps vs. Streamlit vs. Evidence benchmark summary](docs/screenshots/benchmark_summary.png)

- **34% less code than Streamlit** (`187` vs. `284` non-blank LoC; `229` in Evidence) across 5 BI tasks.
- **13.3× faster view transforms** (`6.5 ms` in-browser `scope="view"` vs. `86.4 ms` Streamlit rerun) and **3.0× faster warehouse filters** (`33.1 ms` parallel SSE vs. `100.1 ms`).
- **5/5 browserless CI bug catches** via `dot-app validate --execute` (SQL typos, broken chart bindings, invalid chart types, dangling filter params, and DB schema renames) vs. **1/5** with `py_compile` + `ruff`. Reproduce with `uv run python benchmarks/agent-bi-bench/run_bench.py`.

---

## Built for Coding Agents

Give Claude Code, Codex, Cursor, or Antigravity a fast, browserless feedback loop over your entire `.app` suite:

- **Version-matched skill (`dot-app skills`):** Installs `.agents/skills/dot-app/` (or `--claude`) so agents know `.app` grammar, Malloy bindings, Python helpers, and verification idioms out of the box.
- **Blind-agent DAG validation (`dot-app validate --execute`):** Checks HTML, filter/`click-filter`/citation bindings, SQL `EXPLAIN`, Malloy compile, Python AST, and live query output with structured codes (`ERR-COLUMN-NOT-FOUND`, `WARN-EMPTY-RESULT`) and fuzzy *"Did you mean?"* fixes.
- **Terminal execution (`dot-app run`):** Run any app, single query, drill-down, or action button with `--filter k=v --json` — no browser needed.
- **Day-2 maintenance (`dot-app impact`, `dot-app search`, `dot-app init ci`):** Trace every app, chart, table, and `.malloy` model referencing a column before renaming it, plus one-click `Copy error for AI` in dev overlays.

```bash
dot-app skills                                                             # Install coding-agent skill into repo
dot-app validate --execute ./apps                                          # Static + live DAG & schema checks
dot-app run ./apps/revenue.app --query monthly_revenue --filter region=EMEA --json
```

---

## Seamless Bridge with Dot Cloud

Built on the same `.app` format and `@malloydata/malloy` runtime as [Dot](https://getdot.ai) so teams move freely between Git and Dot Cloud:

- **Zero-LLM deterministic replay (`.app.lock`):** Self-host any exported Dot Cloud `.app` + `.app.lock` offline with SHA-256 verification — inspect, re-sign, or eject to literal SQL/Malloy with `dot-app lock status | bless | eject` (and migrate legacy `<chart request="..."/>` apps via `dot-app migrate`).
- **Context-aware `Ask Dot` handoff:** Pass `--dot-url https://app.getdot.ai` to `dot-app dev` or `dot-app serve` so clicking **Ask Dot** opens Dot prefilled with the active app and filter state.
- **Portability lint & shared layout:** Run `dot-app validate --dot-cloud ./apps` before syncing locally-authored apps back to Dot Cloud; sibling `{app_stem}.assets/` folders match Dot Cloud conventions automatically.

---

## Documentation

| Guide | What's inside |
| --- | --- |
| [**Authoring Guide**](docs/authoring.md) | `.app` syntax, `<theme preset>`, `_defaults.app`, `<query src>`, `<md>` citations, `click-filter`, Python API, quiet source/SQL inspection |
| [**CLI Reference**](docs/cli.md) | `hello`, `examples`, `init`, `skills`, `doctor`, `dev`, `run`, `validate`, `impact`, `search`, `lock`, `migrate`, `serve`, and `export` (HTML/PDF/JSON & static site) |
| [**Configuration & Security**](docs/configuration.md) | `connections.yaml`, Malloy config, warehouse extras, 3-tier Python sandbox policy, RLS, and all environment variables |
| [**Deployment & Embedding**](docs/deployment.md) | Docker & Compose, Google Cloud Run + IAP, `--auth proxy` / OIDC, GitHub Pages static site export, and `@getdot/app-components` |

**More:** [Coding-Agent Skill](skills/dot-app/SKILL.md) · [VS Code / Cursor Extension](vscode-extension/) · [Security Policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [License (Apache 2.0)](LICENSE) · [Third-Party Notices](THIRD_PARTY_NOTICES.md)
