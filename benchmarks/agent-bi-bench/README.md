# Agent BI Benchmark (`agent-bi-bench`)

A reproducible local benchmark comparing **Dot Apps (`.app`)**, **Streamlit (`1.68.0`)**, and **Evidence (SQL + Markdown)** on the exact same 5-task executive BI suite backed by [`examples/data/warehouse.duckdb`](../../examples/data/warehouse.duckdb) (`orders`: 1,152 rows, `2025-01-15` to `2026-12-15`).

![Agent BI Benchmark Summary](./benchmark_summary.png)

## Summary of Measured Results

Measured on **Apple M5 (10-core, Darwin 26.3)**, Python `3.12.13`, DuckDB `1.5.6`, `dot-app 0.1.0`, `Streamlit 1.68.0`, `ruff 0.17.6`, Playwright Chromium `151.0.7922.34`. Raw per-trial numbers and diagnostics are recorded in [`results.json`](./results.json).

| Dimension | Dot Apps (`.app`) | Streamlit (`1.68.0`) | Evidence (SQL + MD) |
|---|---:|---:|---:|
| **Authoring Footprint (Total LoC)** | **187 LoC** (3 files; 181 app + 6 config) | 284 LoC (2 files) | 229 LoC (4 files; 225 app/SQL + 4 config) |
| **View Transform Latency (`Rebase 100`, median)** | **6.5 ms** (`0` backend queries) | 86.4 ms (`1` WS rerun) | *N/A (static build / DuckDB-WASM)* |
| **Filter Change Latency (`Region = EMEA`, median)** | **33.1 ms** (`1` SSE stream) | 100.1 ms (`1` WS rerun) | *N/A (static build / DuckDB-WASM)* |
| **Browserless CI Bug Catch (5 injected bugs)** | **5 / 5 (100%)** (`dot-app validate --execute`) | 1 / 5 (20%) (`py_compile` + `ruff`) | *See notes below* |

### Per-Trial Latency Breakdown (Chromium 151, 1 warm-up + 5 measured trials)

| Interaction | Framework | Median | Mean | Min–Max | Trials (ms) | Backend Calls |
|---|---|---:|---:|---:|---|---:|
| `Raw` → `Rebase 100` | **Dot Apps** | **6.5 ms** | 6.52 ms | 6.2–6.8 ms | `6.5, 6.8, 6.8, 6.3, 6.2` | `0` HTTP/SSE |
| `Raw` → `Rebase 100` | Streamlit | 86.4 ms | 85.82 ms | 79.4–92.1 ms | `79.4, 91.3, 86.4, 92.1, 79.9` | `1` WS rerun |
| `Region: All` → `EMEA` | **Dot Apps** | **33.1 ms** | 33.68 ms | 30.6–39.3 ms | `39.3, 33.7, 31.7, 33.1, 30.6` | `1` SSE stream |
| `Region: All` → `EMEA` | Streamlit | 100.1 ms | 102.08 ms | 77.5–123.5 ms | `100.1, 123.5, 77.5, 118.1, 91.2` | `1` WS rerun |

### Browserless CI Bug-Catch Breakdown (5 Realistic Coding-Agent Mistakes)

Each bug is injected into an isolated temporary copy of the dashboard and database (leaving repository files untouched):

| # | Injected Bug | Dot Apps (`dot-app validate --execute`) | Streamlit (`py_compile` + `ruff check`) |
|---|---|---|---|
| 1 | SQL column typo (`SUM(revneue)`) | **Caught** (`Binder Error` at line 23, `headline`) | Missed (`All checks passed!`) |
| 2 | Broken chart column binding (`gross_rev`) | **Caught** (`ERR-COLUMN-NOT-FOUND` at line 94) | Missed (`All checks passed!`) |
| 3 | Invalid chart type (`bar-3d` / `stack-3d`) | **Caught** (`ERR-CHART-TYPE`, suggests `bar-h`) | Missed (`All checks passed!`) |
| 4 | Dangling filter param (`$regin` / `regin_val`) | **Caught** (residual `$marker ['regin']` at line 23) | **Caught** (`F821 Undefined name 'regin_val'`) |
| 5 | Warehouse schema rename (`revenue` → `booked_revenue`) | **Caught** (`Binder Error` across all 4 queries) | Missed (`All checks passed!`) |

## The 5 BI Tasks

All three implementations target the same 5 tasks on `warehouse.duckdb`:

1. **Executive Revenue Dashboard**: 4 KPIs (`Total Revenue`, `Gross Margin`, `Won Deals`, `Avg Deal Size`), Monthly Revenue vs. Target line chart, Stacked Bar by Product, and Region/Segment/Product filters.
2. **Instant View Transforms**: `Basis` (`Raw` / `Rebase 100` / `% change`), trailing moving average `Smooth (mo)` (`1..6`), and `Linear` / `Log` y-axis scale.
3. **Cross-Filtering Gross Margin Heatmap**: Region × Product gross margin heatmap where clicking a cell filters the dashboard by `product`.
4. **Schema-Rename Maintenance**: Detecting a warehouse rename (`revenue` → `booked_revenue`) headlessly without opening a browser.
5. **Narrative Executive Board Memo**: Live prose with inline formatted metric citations (`{{headline.total_revenue | currency_compact}}`), 4 KPIs, quarterly segment margin heatmap, and a formatted regional scorecard table.

### Implementations

- **Dot Apps**: [`apps/dot_apps/revenue_dashboard.app`](./apps/dot_apps/revenue_dashboard.app), [`apps/dot_apps/board_memo.app`](./apps/dot_apps/board_memo.app), [`apps/dot_apps/connections.yaml`](./apps/dot_apps/connections.yaml)
- **Streamlit**: [`apps/streamlit/revenue_dashboard.py`](./apps/streamlit/revenue_dashboard.py), [`apps/streamlit/board_memo.py`](./apps/streamlit/board_memo.py)
- **Evidence**: [`apps/evidence/pages/index.md`](./apps/evidence/pages/index.md), [`apps/evidence/pages/memo.md`](./apps/evidence/pages/memo.md), [`apps/evidence/sources/warehouse/orders.sql`](./apps/evidence/sources/warehouse/orders.sql), [`apps/evidence/sources/warehouse/connection.yaml`](./apps/evidence/sources/warehouse/connection.yaml)

## How to Reproduce

Run the complete benchmark (authoring footprint, 5 CI bug-injection tests, and live Chromium Playwright trials on ports `8531` and `8532`):

```bash
uv run python benchmarks/agent-bi-bench/run_bench.py
```

Regenerate the summary chart from `results.json`:

```bash
uv run --with matplotlib python benchmarks/agent-bi-bench/generate_chart.py
```

## Methodology & Honest Caveats

- **LoC Counting**: Counts strictly non-blank, non-comment lines across all files required to run the 5-task suite. Both total LoC (including connection YAML) and app-only LoC are reported in `results.json`.
- **Latency Measurement**: Both servers run locally against the identical read-only DuckDB file (Streamlit uses `@st.cache_resource` with `con.cursor()` so it pays zero connection-reopen overhead on reruns). Latency is measured inside real Chromium from capture-phase `pointerdown`/`click` (`performance.now()`) to `MutationObserver` + `requestAnimationFrame` once both KPI values and chart SVG ticks visually update. Dropdown open animation is excluded identically for both frameworks.
- **Streamlit's Strengths**: Streamlit excels when an app needs arbitrary imperative Python state machines, ML model inference, custom Python widgets, or multi-step forms. Streamlit also provides `streamlit.testing.v1.AppTest` for writing custom pytest suites that can catch runtime errors—the difference measured here is zero-test-code static CI (`py_compile` + `ruff`) versus Dot Apps' built-in declarative contract validation (`dot-app validate --execute`).
- **Evidence's Strengths**: Evidence shines for static, CDN-hosted reports where source tables are extracted once at build time into Parquet and queried client-side via DuckDB-WASM (giving zero-server hosting and fast client-side filtering on extracted datasets, with build-time SQL validation via `evidence build`). Evidence is excluded from the live server-backed latency trials because it does not run live warehouse queries on filter change, and its Markdown implementation omits built-in Log-scale toggles and heatmap click-to-filter bindings which are not declarative component attributes in standard Evidence.
