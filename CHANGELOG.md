# Changelog

All notable changes to **Dot Apps** (`dot-apps`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-02

Initial standalone open-source release of **Dot Apps** — a self-hostable interactive data application runtime for declarative `.app` files.

### Added

- **`.app` v2 Runtime & Execution Engine (`dot_apps`)**
  - Single-file declarative HTML `.app` parser with line-number error diagnostics and precompilation.
  - Parallel query DAG scheduler with Server-Sent Events (SSE) streaming, per-query caching, and per-viewer cache isolation.
  - Zero-LLM deterministic replay of Dot Cloud `.app` + `.app.lock` bundles.
- **Native Warehouse & Semantic-Layer Connectors**
  - Literal SQL (`<query type="raw-sql">`) across DuckDB, PostgreSQL, BigQuery, Snowflake, and ClickHouse configured via `connections.yaml` with `${ENV_VAR:-default}` interpolation.
  - Literal **Malloy** (`<query type="malloy">`) with parameter binding and bundled MIT `packages/malloy-engine` daemon (auto-spawned on loopback or externalized via `MALLOY_ENGINE_URL` + `MALLOY_ENGINE_TOKEN`).
- **3-Tier Python Execution Sandbox (`<query type="python">`)**
  - Default persistent warm stripped-env worker pool (`--python-sandbox=subprocess`) for ~5–90ms interactive updates with zero warehouse credential inheritance and explicit `--python-env VAR` allowlisting.
  - Linux Bubblewrap isolation (`--python-sandbox=bwrap`) with `--unshare-net` and read-only host FS for multi-team hosting.
  - Strict BI mode (`--no-python`) to disable Python execution completely.
  - Typed `params`, upstream DataFrames (`load_df`), deterministic Plotly figures (`save_figure`), file uploads (`<filter type="file">`), and action triggers (`<button action="...">` with `set_message`).
- **`@getdot/app-components` Vue 3 Component Kit & Power-User Shell**
  - 13+ native SVG/Vue BI charts (`bar`, `line`, `area`, `combo`, `pie`/`donut`, `scatter`, `bubble`, `heatmap`, `waterfall`, `treemap`, `facet`, `kpi` sparklines/targets, `gauge`) plus unified light/dark themes.
  - Flat, `group-by` hierarchy, and multi-level `pivot` tables with subtotals, grand totals, client-side formulas (`total()`, `rank()`), search, and CSV export.
  - Zero-rerun client-side `scope="view"` controls (scale, smoothing, rebase, period-over-period).
  - Power-user viewer shell: **Query Execution Waterfall & Python `stdout` Inspector (`I`)**, **`⌘K` Command Palette**, **`R` Rerun**, **`C` Clear Cache**, **Wide Mode**, **Share Link**, **Print / PDF**, and **Copy Error for AI**.
- **`dot-app` CLI**
  - `dot-app hello` — zero-setup 4-app showcase launcher (`uvx dot-apps hello`).
  - `dot-app init` — scaffold starter workspaces with `--template sql | malloy | python`.
  - `dot-app dev` — local dev server with WebSocket hot reload, `--open`, and inline line-number error overlay.
  - `dot-app serve` — production server with `--auth`, `--python-sandbox`, `--python-env`, `--cache-ttl`, and `--dot-url`.
  - `dot-app validate` — CI validation across `.app` syntax, bindings, SQL `EXPLAIN`/`DESCRIBE`, Malloy `/compile`, and Python AST (`--json`, `--strict`).
  - `dot-app doctor` — environment, Node/Malloy, sandbox, and connection health diagnostics (`--json`).
  - `dot-app export` — snapshot export to JSON or headless PDF via Playwright.
- **Authentication & Row-Level Security (RLS)**
  - Pluggable `--auth none | proxy | oidc` modes mapping viewer identity (`${user_email}`) and attributes (`${attr.*}`) into query defaults, cache keys, and per-viewer upload isolation.
- **Developer & AI Authoring Tooling**
  - Bundled 4-app example gallery (`examples/`).
  - Coding-agent skill (`skills/dot-app/`) for Claude Code, Cursor, Codex, and Antigravity.
  - VS Code / Cursor extension (`vscode-extension/`) with embedded HTML/SQL/Malloy/Python grammars and snippets.
  - Multi-stage production `Dockerfile` and `docker-compose.yml`.

[Unreleased]: https://github.com/Snowboard-Software/dot-apps/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Snowboard-Software/dot-apps/releases/tag/v0.1.0
