# Dot Apps

[![CI](https://github.com/Snowboard-Software/dot-apps/actions/workflows/ci.yml/badge.svg)](https://github.com/Snowboard-Software/dot-apps/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Python 3.11+](https://img.shields.io/badge/python-3.11%2B-3776ab.svg)](https://www.python.org/)

Single-file HTML data apps for SQL, Malloy, and Python.

Self-hostable, Git-diffable, and built so both people and coding agents can write, validate, and maintain dashboards without a browser — with no LLM required at runtime.

![Malloy Revenue Pulse running in Dot Apps](docs/screenshots/malloy_revenue_light.png)

---

## Quickstart

```bash
uv tool install https://github.com/Snowboard-Software/dot-apps/releases/download/v0.1.2/dot_apps-0.1.2-py3-none-any.whl
dot-app hello                       # Run the 6-app showcase gallery
dot-app init my-apps --with-skill   # Scaffold a workspace + coding-agent skill
dot-app dev my-apps --open          # Local server with hot reload
```

`dot-apps` and `@getdot/app-components` are not published to PyPI or npm yet, so install them from the [GitHub release](https://github.com/Snowboard-Software/dot-apps/releases/tag/v0.1.2). With pip, inside a Python 3.11+ virtual environment:

```bash
pip install https://github.com/Snowboard-Software/dot-apps/releases/download/v0.1.2/dot_apps-0.1.2-py3-none-any.whl
```

To install from the tagged source instead, use `pip install "git+https://github.com/Snowboard-Software/dot-apps@v0.1.2"`. The Vue component kit installs from the same release with `npm install https://github.com/Snowboard-Software/dot-apps/releases/download/v0.1.2/getdot-app-components-0.1.2.tgz` (see [Embedding](docs/deployment.md#embedding-getdotapp-components)).

SQL, Python, Plotly, Markdown, and lockfile apps work out of the box. Live `<query type="malloy">` also needs Node 20+ and `packages/malloy-engine`, which the Docker image ships. In a source checkout, Malloy queries fail until you run `npm ci` in `packages/malloy-engine`. A release install has no engine: `dot-app hello` replays the Malloy showcase from its verified SQL lockfile, and pointing `DOT_APPS_MALLOY_ENGINE_DIR` at a checkout's `packages/malloy-engine` (after `npm ci`) runs Malloy live.

### What an `.app` file looks like

```html
<!doctype html>
<head>
  <title>Revenue Pulse</title>
  <theme preset="executive" />
  <filter name="region" type="select" options="EMEA, US, APAC" />
  <query name="rev" type="raw-sql">
    SELECT month, region, SUM(revenue) AS revenue
    FROM read_csv_auto('sales.csv')
    WHERE ($region IS NULL OR region = $region)
    GROUP BY 1, 2 ORDER BY 1
  </query>
</head>
<body>
  <filter-bar />
  <md>Booked revenue: **{{rev.revenue | currency_compact}}** — click any series to filter.</md>
  <chart source="rev" type="area" x="month" y="revenue" series="region" stacked="true" click-filter="region" fmt="currency" />
</body>
```

Save it as `revenue.app` next to a `sales.csv` with `month`, `region`, and `revenue` columns, then run `dot-app dev . --open`. External query files (`<query src="...">`), workspace defaults (`_defaults.app`), and 13+ native chart and table components are covered in the [Authoring Guide](docs/authoring.md).

---

## Examples

All six examples ship with `dot-app hello` and can be copied into any project with `dot-app examples <slug>`:

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/malloy_revenue_light.png" alt="Malloy Revenue Pulse" /><br />
      <strong>Semantic BI Dashboard</strong><br />
      Shared Malloy metrics, KPI sparklines, client-side chart transforms, and pivot tables.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/python_simulator_dark.png" alt="ARR Growth Simulator" /><br />
      <strong>Python Simulator</strong><br />
      Live sliders, CSV uploads, Plotly confidence bands, and action buttons in Dark Mode.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/duckdb_explorer_light.png" alt="DuckDB SQL Explorer" /><br />
      <strong>SQL Explorer</strong><br />
      Direct DuckDB, Postgres, Snowflake, BigQuery, or ClickHouse SQL with treemaps and click-filtering.
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/screenshots/executive_board_memo.png" alt="Executive Board Memo" /><br />
      <strong>Executive Board Memo</strong><br />
      Markdown prose with live formatted citations (<code>{{query.col | fmt}}</code>) and lineage popovers.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/launch_control_slideshow.png" alt="Launch Control Deck" /><br />
      <strong>Slideshow Deck</strong><br />
      Keyboard-navigable slides with Python scoring, gauges, and conditional alerts.
    </td>
    <td width="33%" valign="top">
      <img src="docs/screenshots/locked_dot_cloud.png" alt="Locked Dot Cloud Report" /><br />
      <strong>Locked Report</strong><br />
      Deterministic offline SQL replay from an exported <code>.app</code> + <code>.app.lock</code> file.
    </td>
  </tr>
</table>

---

## How It Compares

Measured on the same DuckDB dataset (`1,152` rows): 3 alternating blind creation runs building a 4-app suite (BI dashboard, board memo, Python/Plotly ARR simulator, and a Python/CSV-upload/write-back pricing lab) with Codex (`gpt-6.2-sol`, `medium` reasoning, 12/12 pages Chromium-verified for both) plus Playwright interaction latency (5 trials, median) — [methodology & raw JSON](benchmarks/agent-bi-bench/README.md):

| | Streamlit (`1.68`) | Evidence | Dot Apps |
| --- | --- | --- | --- |
| **Agent creation time (4-app suite)** | 254.6 s (18 tool calls) | *—* | **180.0 s** (9 tool calls, 29% faster) |
| **Agent creation cost (`gpt-6.2-sol`)** | \$0.25 (`11,080` out tok) | *—* | **\$0.18** (`7,498` out tok, 28% cheaper) |
| **Code written** | 651 LoC (4-app median) | 229 LoC (ref) | **433 LoC** (4-app median, 33% less) |
| **View transform (`Rebase 100`)** | 86.4 ms (full rerun) | *Static build* | **6.5 ms** (in-browser, 0 queries) |
| **Filter change (`Region = EMEA`)** | 100.1 ms (full rerun) | *Static build* | **33.1 ms** (parallel SSE) |
| **Browserless CI bug catch** | 1 / 5 (`py_compile` + `ruff`) | Build-time SQL | **5 / 5** (`dot-app validate --execute`) |
| **Languages** | Python | SQL + Markdown | SQL, Malloy, and Python in one file |
| **Security & RLS** | Runs in server process; DIY auth | Static output | Isolated Python worker, proxy/OIDC auth, RLS |
| **Hosting & license** | Live server (Apache 2.0) | Static site (MIT) | Live server **or** static export, Apache 2.0 |

Reproduce from a source checkout: install Playwright once with `uv sync && uv pip install playwright && uv run playwright install chromium`, then run `uv run python benchmarks/agent-bi-bench/run_bench.py`. The creation benchmark (`uv run python benchmarks/agent-bi-bench/run_creation_bench.py --trials 3`) also needs the Codex CLI and spends model usage.

---

## Coding Agents & CI

Because `.app` files are declarative HTML, coding agents (Claude Code, Codex, Cursor) can edit a dashboard and verify it from the terminal without opening a browser:

```bash
dot-app skills                              # Install the version-matched agent skill
dot-app validate --execute ./apps           # Check HTML, SQL, Malloy, Python, and chart column bindings
dot-app run ./apps/revenue.app --json       # Inspect live query outputs from the terminal
dot-app impact revenue ./apps               # Find every chart and model affected by a column rename
```

Broken SQL, typos, and mismatched chart bindings fail fast with a line number and a fix. With `type="bar-3d"` and `y="gross_rev"` in the example above, `dot-app validate --execute . --json` exits 1 and reports these issues (trimmed):

```json
[
  {
    "code": "ERR-CHART-TYPE",
    "line": 16,
    "message": "unknown chart type 'bar-3d', valid: area, bar, bar-h, ... Did you mean 'bar-h'?",
    "fix": "Change type=\"bar-3d\" to type=\"bar-h\"."
  },
  {
    "code": "ERR-COLUMN-NOT-FOUND",
    "line": 16,
    "query": "rev",
    "message": "<chart source=\"rev\"> column 'gross_rev' not found. Available columns: month, region, revenue.",
    "fix": "Use one of: month, region, revenue."
  }
]
```

---

## Dot Cloud Compatibility

Dot Apps runs the same `.app` format as [Dot](https://getdot.ai) with no vendor lock-in:

- **Offline replay:** Self-host exported Dot Cloud `.app` + `.app.lock` files with SHA-256 verification, or eject them to plain SQL/Malloy (`dot-app lock eject`).
- **Optional handoff:** Pass `--dot-url https://app.getdot.ai` to add an **Ask Dot** link carrying the current app and filter state.

---

## Documentation

- [**Authoring Guide**](docs/authoring.md) — `.app` syntax, themes, `_defaults.app`, `<query src>`, `<md>` citations, `click-filter`, Python API
- [**CLI Reference**](docs/cli.md) — `hello`, `init`, `dev`, `run`, `validate`, `impact`, `search`, `lock`, `migrate`, `serve`, `export`
- [**Configuration & Security**](docs/configuration.md) — `connections.yaml`, warehouses, Python sandboxing, proxy/OIDC auth, RLS
- [**Deployment & Embedding**](docs/deployment.md) — Docker, Cloud Run + IAP, GitHub Pages static export, `@getdot/app-components`
- [**Agent BI Benchmark**](benchmarks/agent-bi-bench/README.md) — 5-task suite, harness scripts, and `results.json`

[Agent Skill](skills/dot-app/SKILL.md) · [VS Code Extension](vscode-extension/) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [License (Apache 2.0)](LICENSE)
