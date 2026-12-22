# Changelog

All notable changes to **Dot Apps** (`dot-apps`) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-22

### Added
- **`@getdot/app-components` host and list helpers:** `localZoneName()` and `formatRelWhen()` date helpers; `TableSkeleton` `dense` rows with per-column definitions; a `modal` prop on `Popover`, so the tap that closes it does not reach the page under it; `v-scroll-fade.y` for lists that scroll up and down; and an `EmptyState` key in `configureDotAppsHost` that `TableEmptyState` draws instead of its own block. All are off unless used.

### Changed
- **Touch screens:** `BaseTable` columns are not resizable where there is no hover, so a table is no longer widened past its frame, and `PopoverMenuItem` lines are 40px tall with 14px text under a coarse pointer.
- **Menus:** popovers and selects use the `line` border and, in dark mode, a fill one step above the page with a stronger edge; inside a themed app their fill follows its card. `PopoverMenuItem` has a keyboard focus ring and a disabled style.
- **Tooltips:** a trigger that appears under a pointer that is not moving waits for it to move before showing its tooltip.

### Fixed
- **`BaseTable` hidden columns:** a column hidden at the current screen size no longer takes its minimum width.
- **Straight chart labels no longer overlap on a narrow chart:** an x-axis kept straight (`tickangle: 0`) with category names or its own `tickvals` list now shows every few labels when they would run into each other, and all of them again once the chart has room.

## [0.1.2] - 2026-12-10

### Fixed
- **`to_jsonable` raises on unknown values again:** like Plotly's `PlotlyJSONEncoder` (and Dot's own encoder), a value with no JSON wire format now raises `TypeError` instead of becoming `str(value)`, so a Plotly card holding one fails alone instead of compiling with the object's repr in its chart data. `uuid.UUID`, `Enum` and dataclass values are serialized as orjson does. Warehouse cells, Python DataFrame rows, SSE events, exports, cache keys and Python runner metadata keep the `str` fallback through an explicit `default=str`.

## [0.1.1] - 2026-12-09

### Fixed
- **`@getdot/app-components` Rollup DCE & SFC source exports:** Preserved the 5th `extra` argument (`{ error_code, chart_type }`) in `trackChartError`, preserved `appScriptGate` / `datasetFreshness` / `tableFormat` / `heatmapLayout` exports, and included raw `src/` SFC sources alongside precompiled `dist-lib/` (`./src/*`) so Vite/Vitest consumers can compile components directly with zero duplicate CSS.

## [0.1.0] - 2026-12-09

Initial standalone open-source release of **Dot Apps** — a self-hostable interactive data application runtime for declarative `.app` files.

### Added

- **`.app` v2 Runtime & Execution Engine (`dot_apps`)**
  - Single-file declarative HTML `.app` parser with line-number error diagnostics, precompilation, and workspace-wide `_defaults.app` inheritance.
  - Parallel query DAG scheduler with Server-Sent Events (SSE) streaming, per-query caching, and per-viewer cache isolation.
  - Zero-LLM deterministic replay of Dot Cloud `.app` + `.app.lock` bundles.
- **Native Warehouse & Semantic-Layer Connectors**
  - Literal SQL (`<query type="raw-sql">`) across DuckDB, PostgreSQL, BigQuery, Snowflake, and ClickHouse configured via `connections.yaml` with `${ENV_VAR:-default}` interpolation.
  - Literal **Malloy** (`<query type="malloy">`) with parameter binding, bundled MIT `packages/malloy-engine` daemon (auto-spawned on loopback or externalized via `MALLOY_ENGINE_URL` + `MALLOY_ENGINE_TOKEN`), and verified SQL lockfile fallback when Node is unavailable.
- **3-Tier Python Execution Sandbox (`<query type="python">`)**
  - Default persistent warm stripped-env worker pool (`--python-sandbox=subprocess`) for low-latency interactive updates with zero warehouse credential inheritance and explicit `--python-env VAR` allowlisting.
  - Linux Bubblewrap isolation (`--python-sandbox=bwrap`) with `--unshare-net` and read-only host FS for multi-team hosting.
  - Strict BI mode (`--no-python`) to disable Python execution completely.
  - Typed `params`, upstream DataFrames (`load_df`), deterministic Plotly figures (`save_figure`), file uploads (`<filter type="file">`), and action triggers (`<button action="...">` with `set_message`).
- **`@getdot/app-components` Vue 3 Component Kit & Viewer Shell**
  - 13+ native SVG/Vue BI charts (`bar`, `line`, `area`, `combo`, `pie`/`donut`, `scatter`, `bubble`, `heatmap`, `waterfall`, `treemap`, `facet`, `kpi` sparklines/targets, `gauge`) plus unified light/dark themes.
  - Flat, `group-by` hierarchy, and multi-level `pivot` tables with subtotals, grand totals, client-side formulas (`total()`, `rank()`), search, and CSV export.
  - Zero-rerun client-side `scope="view"` controls (scale, smoothing, rebase, period-over-period).
  - Clean viewer shell: collapsible folder sidebar (`[`), Gallery Home, app title menu for viewing `.app` source and compiled SQL, data freshness popover with `R` refresh, light/dark theme toggle, optional `--dot-url` Ask Dot handoff, and inline dev error overlay.
- **`dot-app` CLI**
  - `dot-app hello` — zero-setup 6-app showcase launcher (`uvx dot-apps hello`, with `--eject` to copy locally).
  - `dot-app init` — scaffold starter workspaces with `--template sql | malloy | python`.
  - `dot-app dev` — local dev server with WebSocket hot reload, `--open`, and inline line-number error overlay.
  - `dot-app serve` — production server with `--auth`, `--python-sandbox`, `--python-env`, `--cache-ttl`, and `--dot-url`.
  - `dot-app validate` — CI validation across `.app` syntax, bindings, SQL `EXPLAIN`/`DESCRIBE`, Malloy `/compile`, and Python AST (`--execute`, `--json`, `--strict`).
  - `dot-app run` — execute an app or single named query from the terminal (`--query`, `--filter`, `--json`).
  - `dot-app export` — export a single app snapshot (standalone HTML, JSON, or headless PDF via Playwright) or a full workspace directory as a static gallery site (GitHub Pages–ready with `.nojekyll`).
  - `dot-app impact`, `dot-app search`, `dot-app migrate`, `dot-app examples`, `dot-app skills`, and `dot-app doctor` — lineage tracing, workspace search, legacy Dot Cloud migration, example scaffolding, coding-agent skill installation, and environment health diagnostics.
- **Authentication & Row-Level Security (RLS)**
  - Pluggable `--auth none | proxy | oidc` modes mapping viewer identity (`${user_email}`) and attributes (`${attr.*}`) into query defaults, cache keys, and per-viewer upload isolation.
- **Developer & AI Authoring Tooling**
  - Bundled 6-app example gallery (`examples/`), including Malloy, DuckDB SQL, interactive Python simulator, locked Dot Cloud replay, executive board memo, and slideshow apps.
  - Coding-agent skill (`skills/dot-app/`) for Claude Code, Cursor, Codex, and Antigravity.
  - VS Code / Cursor extension (`vscode-extension/`) with embedded HTML/SQL/Malloy/Python grammars and snippets.
  - Multi-stage production `Dockerfile` and `docker-compose.yml`.

[Unreleased]: https://github.com/Snowboard-Software/dot-apps/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/Snowboard-Software/dot-apps/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/Snowboard-Software/dot-apps/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/Snowboard-Software/dot-apps/releases/tag/v0.1.0
