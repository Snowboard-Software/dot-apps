# Third-Party Notices

Dot Apps (`dot-apps`) incorporates and depends on open-source software. Below are the notices and license attributions for key third-party components.

---

## `malloydata/malloyyo` (`packages/malloy-engine`)

- **Repository:** https://github.com/malloydata/malloyyo
- **License:** MIT License
- **Usage:** `packages/malloy-engine` embeds `@malloydata/malloy` directly as a stateless HTTP compile/execute engine adapted from `malloydata/malloyyo`'s `src/lib/malloy.ts`.

---

## `@malloydata/malloy` (and `@malloydata/db-*` connectors)

- **Repository:** https://github.com/malloydata/malloy
- **License:** MIT License
- **Usage:** Malloy semantic-layer compiler, runtime, and database connectors (`@malloydata/db-duckdb`, `@malloydata/db-postgres`, `@malloydata/db-bigquery`, `@malloydata/db-snowflake`, `@malloydata/db-mysql`, `@malloydata/db-trino`, `@malloydata/db-databricks`).

---

## Vue 3 (`vue`)

- **Repository:** https://github.com/vuejs/core
- **License:** MIT License
- **Usage:** Reactive UI framework powering `@getdot/app-components` and the standalone SPA viewer shell.

---

## Plotly.js (`plotly.js`)

- **Repository:** https://github.com/plotly/plotly.js
- **License:** MIT License
- **Usage:** Client-side rendering of Python-generated Plotly figures (`<chart type="plotly">`).

---

## D3 (`d3-color`, `d3-format`, `d3-hierarchy`, `d3-shape`, `d3-time-format`)

- **Repository:** https://github.com/d3/d3
- **License:** ISC License (MIT-compatible permissive license)
- **Usage:** Treemap layout, SVG path generators, color spaces, and numeric/time formatting in native charts.

---

## Reka UI (`reka-ui`)

- **Repository:** https://github.com/unovue/reka-ui
- **License:** MIT License
- **Usage:** Accessible headless UI primitives (popovers, select menus, tabs, tooltips, sliders) in `@getdot/app-components`.

---

## DuckDB (`duckdb`)

- **Repository:** https://github.com/duckdb/duckdb
- **License:** MIT License
- **Usage:** In-process analytical SQL database engine for local `.app` workspaces, CSV/Parquet analytics, and Malloy DuckDB execution.
