# CLI Reference (`dot-app`)

Install from the GitHub release as shown in the [README Quickstart](../README.md#quickstart); the package is not on PyPI yet. Check your installed version at any time with `dot-app --version` (`-V`).

---

## Command Summary

| Command | Purpose |
| --- | --- |
| `dot-app hello` | Launch the bundled 6-app showcase gallery with zero setup |
| `dot-app examples` | List or copy any bundled showcase app (with data/queries/scripts) |
| `dot-app init` | Scaffold a starter workspace (`sql` \| `malloy` \| `python`) or GitHub Actions CI |
| `dot-app skills` | Install the version-matched coding-agent skill into a repo |
| `dot-app doctor` | Verify Python, DuckDB, Node/Malloy, `bwrap`, Playwright, and `connections.yaml` |
| `dot-app dev` | Run local dev server with WebSocket hot reload and inline error overlay |
| `dot-app run` | Execute an app or single query in the terminal (browserless agent loop) |
| `dot-app validate` | Static syntax/SQL/Malloy/Python AST checks, live DAG `--execute`, or `--dot-cloud` lint |
| `dot-app impact` | Trace every reference to a column, metric, or filter across apps and `.malloy` models |
| `dot-app search` | Case-insensitive full-text search across titles, markdown, cards, and queries |
| `dot-app lock` | Inspect (`status`), re-sign (`bless`), or promote (`eject`) `.app.lock` files |
| `dot-app migrate` | Deterministically migrate legacy Dot Cloud `<chart request="..."/>` apps |
| `dot-app serve` | Run the production self-hosted server with auth, caching, and sandbox policies |
| `dot-app export` | Export a single app (HTML/JSON/PDF) or a full workspace static site |

---

## `dot-app hello` & `dot-app examples`

Launch the built-in 6-app interactive showcase immediately — no clone, warehouse, or API keys required:

```bash
dot-app hello
dot-app hello --port 8501 --no-open
dot-app hello --eject ./showcase-copy        # Copy the full 6-app gallery to disk and exit
```

Key flags: `--host` (default `127.0.0.1`), `--port` (default `8501`, auto-picks next free port if busy), `--no-open`, `--eject DIR`, `--dot-url URL`, `--verbose` (`-v`).

List or copy any single bundled showcase app (along with its `data/`, `queries/`, `scripts/`, `malloy/`, and `connections.yaml` dependencies):

```bash
dot-app examples
dot-app examples executive_board_memo --dir ./my-apps
dot-app examples --json
```

Key flags: `--dir` (`-d`), `--force`, `--json`.

---

## `dot-app init`

Scaffold a starter workspace (`connections.yaml`, sample CSV, starter `01_overview.app`) or a GitHub Actions PR validation workflow:

```bash
dot-app init my-apps --template sql --with-skill --ci
dot-app init my-malloy --template malloy     # Shortcut: --malloy
dot-app init my-sim --template python
dot-app init ci ./apps                       # Creates .github/workflows/dot-apps-validate.yml
```

Key flags: `--template` / `-t` (`sql` | `malloy` | `python`), `--malloy`, `--with-skill`, `--ci`, `--force`.

---

## `dot-app skills`

Install the version-matched `dot-app` coding-agent skill into `.agents/skills/dot-app/` so Claude Code, Codex, Cursor, and Antigravity automatically know `.app` syntax, Malloy bindings, Python helpers, and validation commands:

```bash
dot-app skills                               # Installs into ./.agents/skills/dot-app/
dot-app skills ./my-apps --claude            # Also installs into ./.claude/skills/dot-app/
```

---

## `dot-app doctor`

Check your local or container environment — Python & DuckDB alignment, Node.js, bundled `malloy-engine`, Malloy env secrets, Linux `bwrap`, Playwright, `connections.yaml` connectivity, and Dot Cloud `malloy/project.json` auto-bridge:

```bash
dot-app doctor ./my-apps
dot-app doctor ./my-apps --connections ./connections.yaml --json
```

---

## `dot-app dev`

Run the local development server with instant WebSocket hot reload on edits to `.app`, `_defaults.app`, `.sql`, `.py`, `.malloy`, and data files, plus an inline line-number error overlay:

```bash
dot-app dev ./apps --port 8501 --open
dot-app dev ./apps/revenue.app --dot-url https://app.getdot.ai
```

Key flags: `--host` (`127.0.0.1`), `--port` (`8501`), `--connections` (`-c`), `--python-sandbox` (`subprocess` | `bwrap` | `disabled`), `--no-python`, `--python-env VAR` (repeatable), `--dot-url URL`, `--open`, `--verbose` (`-v`).

---

## `dot-app run`

Execute an entire `.app` DAG or a single named query (including `on-demand` drills and `trigger="action"` queries) directly in the terminal — ideal for coding agents, scripts, and smoke tests:

```bash
dot-app run ./apps/revenue.app --filter region=EMEA --rows 10
dot-app run ./apps/revenue.app --query monthly_revenue --filter region=EMEA --json
```

Key flags: `--query` (`-q`), `--filter` (`-f`, repeatable `key=value`), `--connections` (`-c`), `--rows` (`-n`, default `5`), `--json`. Exits non-zero if any parse error, unknown filter, or query failure occurs.

---

## `dot-app validate`

Validate `.app` files statically or by executing the full DAG in CI and coding-agent loops:

```bash
dot-app validate ./apps --json --strict
dot-app validate --execute ./apps            # Runs queries (including Python), checks schemas & prints row/Plotly summaries
dot-app validate --execute --smoke-filters ./apps  # Also tests non-null filter execution across data filters
dot-app validate --dot-cloud ./apps          # Lints portability for Dot Cloud sync
```

- **Static checks (default):** HTML structure, filter/button/`click-filter`/`{{query.col | fmt}}` bindings, SQL `EXPLAIN`/`DESCRIBE`, Malloy compilation, lockfile SHA-256 verification, and Python AST syntax.
- **Live DAG checks (`--execute` / `-x`):** Executes non-action queries and emits structured blind-agent diagnostic codes (`ERR-CHART-TYPE`, `ERR-COLUMN-NOT-FOUND`, `WARN-EMPTY-RESULT`, `WARN-COLUMN-ALL-NULL`) with fuzzy *"Did you mean?"* suggestions and fix hints.
- **Dot Cloud portability (`--dot-cloud`):** Flags standalone-only extensions (such as `<chart type="plotly">`, `<filter type="file">`, `trigger="action"` buttons, or literal `type="malloy"` blocks) before syncing an app back into Dot Cloud.

Key flags: `--connections` (`-c`), `--no-explain`, `--execute` (`-x`), `--dot-cloud`, `--json`, `--allow-empty`, `--strict`, `--verbose` (`-v`).

---

## `dot-app impact` & `dot-app search`

Day-2 maintenance commands for refactoring metrics and navigating large workspaces:

```bash
# Trace every app, src= file, filter, chart, KPI, table, citation, and .malloy model referencing a field
dot-app impact total_revenue ./apps
dot-app impact total_revenue ./apps --json

# Full-text search across app titles, filenames, headings, <md>, component titles, and query bodies
dot-app search margin ./apps
dot-app search margin ./apps --json
```

---

## `dot-app lock`

Manage `.app.lock` compiled query lockfiles exported from Dot Cloud for zero-LLM deterministic offline replay:

```bash
dot-app lock status ./apps                           # Inspect SHA-256 verification & staleness (--json)
dot-app lock bless ./apps/report.app                 # Recompute SHA-256 digests after editing locked SQL/Malloy
dot-app lock bless ./apps/report.app --sync-request  # Also sync stored request prose with current .app text
dot-app lock eject ./apps/report.app --remove-lock   # Promote locked queries to literal raw-sql / malloy
```

---

## `dot-app migrate`

Deterministically migrate legacy Dot Cloud `.app` files containing `<chart request="..."/>` into zero-LLM declarative charts and offline `{app_stem}.assets/*.chart.json` artifacts:

```bash
dot-app migrate ./apps/legacy.app --dry-run
dot-app migrate ./apps/legacy.app --write --artifacts-dir ./artifacts
dot-app migrate ./apps/legacy.app --write --eject-lock --sample-live
```

Key flags: `--dry-run` (default), `--write`, `--eject-lock`, `--artifacts-dir DIR`, `--connections` (`-c`), `--sample-live`, `--json`.

---

## `dot-app serve`

Run the production self-hosted server:

```bash
dot-app serve ./apps \
  --host 0.0.0.0 \
  --port 8501 \
  --auth proxy \
  --python-sandbox subprocess \
  --python-env PUBLIC_API_BASE \
  --cache-ttl 300 \
  --dot-url https://app.getdot.ai
```

Key flags: `--host` (`0.0.0.0`), `--port` (`8501`), `--connections` (`-c`), `--auth` (`none` | `proxy` | `oidc`, env `DOT_APPS_AUTH`), `--python-sandbox` (`subprocess` | `bwrap` | `disabled`, env `DOT_APPS_PYTHON_SANDBOX`), `--no-python`, `--python-env VAR` (repeatable), `--cache-ttl` (seconds, default `300`), `--dot-url URL` (env `DOT_URL`).

---

## `dot-app export`

Export either a **single `.app` snapshot** or an **entire workspace static site**:

### Single-File Snapshot Export (HTML / JSON / PDF)

```bash
# Self-contained offline HTML report (embeds charts, tables, and snapshot data)
dot-app export ./apps/revenue.app -o report.html --filter region=EMEA

# Machine-readable JSON dataset & artifact snapshot
dot-app export ./apps/revenue.app -o snapshot.json

# Headless Chromium PDF export (needs Playwright and Chromium, see below)
dot-app export ./apps/revenue.app -o report.pdf --filter region=EMEA
```

PDF export needs Playwright and its Chromium. If you installed with `uv tool install` (the README quickstart), reinstall with Playwright, keeping any extras in the same command (for example `"dot-apps[postgres] @ <wheel URL>"`):

```bash
uv tool install --with-executables-from playwright https://github.com/Snowboard-Software/dot-apps/releases/download/v0.1.2/dot_apps-0.1.2-py3-none-any.whl
playwright install chromium
```

Inside a virtual environment: `pip install playwright && playwright install chromium`.

Key flags: `--output` (`-o`), `--format` (`auto` | `html` | `json` | `pdf`), `--connections` (`-c`), `--filter` (`-f`, repeatable `key=value`), `--allow-partial`.

### Full-Workspace Static Site Export

Pass a workspace directory as the input path and an output folder with `-o` to generate a complete, zero-backend static site ready for GitHub Pages, Netlify, Cloudflare Pages, or any static web server:

```bash
dot-app export ./examples -o ./site
```

This pre-executes every app in the workspace and writes a single self-contained `index.html` (plus `.nojekyll`) under `./site` with embedded datasets, charts, and a navigable gallery using `#/app/<id>` hash routing — requiring no running Python or Node server to host. See [Deployment & Embedding](deployment.md#static-site--github-pages-deployment) for CI publishing examples.

---

**Next:** [Authoring Guide](authoring.md) · [Configuration & Security](configuration.md) · [Deployment & Embedding](deployment.md) · [Back to README](../README.md)
