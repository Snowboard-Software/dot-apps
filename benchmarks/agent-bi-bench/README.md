# Agent BI Benchmark (`agent-bi-bench`)

A reproducible local benchmark comparing **Dot Apps (`.app`)**, **Streamlit (`1.68.0`)**, and **Evidence (SQL + Markdown)** on the exact same 5-task executive BI suite backed by [`examples/data/warehouse.duckdb`](../../examples/data/warehouse.duckdb) (`orders`: 1,152 rows, `2025-01-15` to `2026-12-15`).

## Summary of Measured Results

Measured on **Apple M5 (10-core)**, Python `3.12.13`, DuckDB `1.5.6`, `dot-app 0.1.0`, `Streamlit 1.68.0`, `ruff 0.17.6`, Playwright Chromium `151.0.7922.34`, and `codex-cli 0.173.0` (`gpt-6.2-sol`, `medium` reasoning). Raw per-trial numbers and diagnostics are recorded in [`creation_results.json`](./creation_results.json) and [`results.json`](./results.json).

| Dimension | Dot Apps (`.app`) | Streamlit (`1.68.0`) | Evidence (SQL + MD) |
|---|---:|---:|---:|
| **Agent Creation Time (4-app suite, median)** | **180.0 s** (mean 176.8 s) | 254.6 s (mean 282.5 s) | *Not timed (requires Node scaffold)* |
| **Agent Creation Cost (`gpt-6.2-sol`, median)** | **\$0.181** (mean \$0.178) | \$0.253 (mean \$0.277) | *—* |
| **Agent Tool Calls / Output Tokens / LoC (median)** | **9 cmds / 7,498 tok / 433 LoC** | 18 cmds / 11,080 tok / 651 LoC | *—* |
| **Chromium End-to-End Verification** | **3 / 3 (12/12 pages)** | **3 / 3 (12/12 pages)** | *—* |
| **Reference 2-App Footprint (Total LoC)** | **187 LoC** (3 files; 181 app + 6 config) | 284 LoC (2 files) | 229 LoC (4 files; 225 app/SQL + 4 config) |
| **View Transform Latency (`Rebase 100`, median)** | **6.5 ms** (`0` backend queries) | 86.4 ms (`1` WS rerun) | *N/A (static build / DuckDB-WASM)* |
| **Filter Change Latency (`Region = EMEA`, median)** | **33.1 ms** (`1` SSE stream) | 100.1 ms (`1` WS rerun) | *N/A (static build / DuckDB-WASM)* |
| **Browserless CI Bug Catch (5 injected bugs)** | **5 / 5 (100%)** (`dot-app validate --execute`) | 1 / 5 (20%) (`py_compile` + `ruff`) | *See notes below* |

### Agent Creation Time & Cost Breakdown (v3 4-App Suite, `codex-cli 0.173.0`, `gpt-6.2-sol`, `medium`)

Three alternating blind trials per framework in isolated temporary workspaces (`data/warehouse.duckdb` pre-copied; Streamlit venv pre-installed so neither side pays package-download time; strict workspace isolation with no reading outside the trial directory). Each agent builds **4 full apps** from scratch, deliberately including a 4th hybrid Python operational app designed to favor Streamlit's imperative structure:
1. **`revenue_dashboard`** — Live Region/Segment/Product filters, 4 KPIs with sparklines, Monthly Revenue vs. Target with `Raw` / `Rebase 100` / `% change` + `Smooth (mo)` + `Linear`/`Log` view controls, Stacked Bar by Product, cross-filtering Region × Product Margin Heatmap, and tabbed `Performance Hierarchy` (`region -> segment -> product`) + `Quarterly Pivot` tables.
2. **`board_memo`** — Executive narrative memo with live formatted KPIs, 4 headline tiles, quarterly segment margin heatmap, and regional scorecard table.
3. **`arr_simulator`** — Interactive Python + Plotly ARR Growth Simulator with live sliders (`Starting ARR`, `Growth %`, `Churn %`, `Horizon 12/24/36`), 3 KPIs, Plotly confidence-band fan chart, and monthly projection table.
4. **`pricing_cohort_lab`** *(Streamlit-favored hybrid Python/operational app)* — DuckDB-backed Pricing & Elasticity Scenario Lab with Segment filter, Price Change % & Elasticity sliders, Volume-Cap toggle, optional per-product CSV override uploader, conditional negative-impact warning alert, `Log Scenario` JSON write-back button (`./scenario_log.json`), 4 KPIs, Plotly Baseline vs. Projected Revenue chart, and per-product breakdown table.

API-equivalent cost is computed at published `gpt-6.2-sol` standard list rates (\$2.00 / 1M uncached input, \$0.10 / 1M cached input, \$10.00 / 1M output):

| Trial | Framework | Wall Time | API Cost | Tool Calls | Output Tokens | Reasoning Tokens | Input (Cached) | Generated LoC | Chromium Verified |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | **Dot Apps** | **180.0 s** | **\$0.1814** | 9 | 7,498 | 399 | 497k (467k) | 411 | Pass (`4/4` pages) |
| 2 | **Dot Apps** | **161.1 s** | **\$0.1697** | 9 | 6,882 | 434 | 444k (415k) | 435 | Pass (`4/4` pages) |
| 3 | **Dot Apps** | **189.4 s** | **\$0.1814** | 8 | 8,135 | 623 | 471k (443k) | 433 | Pass (`4/4` pages) |
| **Median** | **Dot Apps** | **180.0 s** | **\$0.1814** | **9** | **7,498** | **434** | **472k (444k)** | **433** | **3 / 3 (12/12 pages)** |
| 1 | Streamlit | 357.1 s | \$0.3719 | 26 | 15,184 | 2,624 | 846k (775k) | 648 | Pass (`4/4` pages) |
| 2 | Streamlit | 254.6 s | \$0.2051 | 18 | 11,080 | 1,501 | 469k (444k) | 692 | Pass (`4/4` pages) |
| 3 | Streamlit | 235.7 s | \$0.2528 | 10 | 10,569 | 1,472 | 393k (336k) | 651 | Pass (`4/4` pages) |
| **Median** | **Streamlit** | **254.6 s** | **\$0.2528** | **18** | **11,080** | **1,501** | **469k (444k)** | **651** | **3 / 3 (12/12 pages)** |

> **Engineering hillclimb unlocked by App 4:** On our initial v3 baseline before adding `from dot import app_dir` and fixing `SKILL.md`'s `<column formula>` / operational idioms, `pricing_cohort_lab` exposed real friction — Dot Apps took 20 tool calls, 250.3 s, and \$0.280 (more expensive than Streamlit's \$0.256 baseline) because agents had to probe the isolated Python worker cwd and look up `<filter type="file">`, `trigger="action"`, and `<if when="...">`. Shipping `dot.app_dir()`, fixing the `SKILL.md` formula bug, and documenting those 5 operational idioms cut Dot Apps on the identical 4-app suite to **9 tool calls (-55%)**, **180.0 s (-28%)**, and **\$0.181 (-35%)** — beating Streamlit by **29% faster median time (37% mean)**, **28% lower median cost (36% mean)**, **50% fewer tool calls**, **71% fewer reasoning tokens**, and **33% less code** while both pass **12/12** Chromium page checks.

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

Both benchmarks drive Chromium through Playwright, which is not a project dependency. From a source checkout, install it into the project environment once (`uv run` keeps it; a later `uv sync` removes it):

```bash
uv sync
uv pip install playwright
uv run playwright install chromium
```

Run the runtime latency, LoC, and 5-bug CI validation benchmark:

```bash
uv run python benchmarks/agent-bi-bench/run_bench.py
```

Run the live Codex coding-agent creation time & cost benchmark (3 alternating trials per framework + independent Chromium verification). It also needs the Codex CLI and spends model usage:

```bash
uv run python benchmarks/agent-bi-bench/run_creation_bench.py --trials 3
```

## Methodology & Honest Caveats

- **LoC Counting**: Counts strictly non-blank, non-comment lines across all files required to run the 5-task suite. Both total LoC (including connection YAML) and app-only LoC are reported in `results.json`.
- **Latency Measurement**: Both servers run locally against the identical read-only DuckDB file (Streamlit uses `@st.cache_resource` with `con.cursor()` so it pays zero connection-reopen overhead on reruns). Latency is measured inside real Chromium from capture-phase `pointerdown`/`click` (`performance.now()`) to `MutationObserver` + `requestAnimationFrame` once both KPI values and chart SVG ticks visually update. Dropdown open animation is excluded identically for both frameworks.
- **Streamlit's Strengths**: Streamlit excels when an app needs arbitrary imperative Python state machines, ML model inference, custom Python widgets, or multi-step forms. Streamlit also provides `streamlit.testing.v1.AppTest` for writing custom pytest suites that can catch runtime errors—the difference measured here is zero-test-code static CI (`py_compile` + `ruff`) versus Dot Apps' built-in declarative contract validation (`dot-app validate --execute`).
- **Evidence's Strengths**: Evidence shines for static, CDN-hosted reports where source tables are extracted once at build time into Parquet and queried client-side via DuckDB-WASM (giving zero-server hosting and fast client-side filtering on extracted datasets, with build-time SQL validation via `evidence build`). Evidence is excluded from the live server-backed latency trials because it does not run live warehouse queries on filter change, and its Markdown implementation omits built-in Log-scale toggles and heatmap click-to-filter bindings which are not declarative component attributes in standard Evidence.
