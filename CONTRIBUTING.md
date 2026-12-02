# Contributing to Dot Apps

Thank you for your interest in contributing to **Dot Apps** (`dot-apps`)! Whether you are fixing a bug, adding a BI component, improving a warehouse connector, or tightening docs, we welcome pull requests of all sizes.

---

## Repository Layout

```text
dot-apps/
├── python/dot_apps/          # FastAPI runtime, CLI, parser, SQL/Malloy/Python executors, auth/RLS
├── packages/
│   ├── components/           # @getdot/app-components (Vue 3 BI components & SPA viewer shell)
│   └── malloy-engine/        # Bundled MIT Node.js Malloy compile/execute engine
├── examples/                 # 4-app showcase workspace (Malloy, DuckDB SQL, Python, Dot Cloud lock)
├── skills/dot-app/           # Coding-agent authoring skill for .app files
├── vscode-extension/         # VS Code / Cursor syntax highlighting & snippets
└── tests/                    # Python pytest suite
```

---

## Development Setup

### Prerequisites

- **Python 3.11+** (3.12 recommended) and **[uv](https://docs.astral.sh/uv/)** (or `pip`)
- **Node.js 20+** (required for `packages/malloy-engine`)
- **[Bun](https://bun.sh/)** (recommended for `packages/components`, or Node 20 / `npm`)

### 1. Clone the repository

```bash
git clone https://github.com/Snowboard-Software/dot-apps.git
cd dot-apps
```

### 2. Set up Python runtime & CLI

```bash
uv venv
uv pip install -e ".[dev]"
```

Activate the virtual environment (`source .venv/bin/activate` on macOS/Linux) or prefix commands with `.venv/bin/`.

Optional warehouse/auth extras for connector work:

```bash
uv pip install -e ".[dev,postgres,bigquery,snowflake,clickhouse,oidc]"
```

### 3. Set up the Malloy engine

```bash
cd packages/malloy-engine
npm ci
cd ../..
```

### 4. Set up the Vue 3 component library & SPA viewer

```bash
cd packages/components
bun install
cd ../..
```

---

## Local Development Loop

### Backend & `.app` hot reload

```bash
dot-app dev ./examples --open
```

The dev server runs on `http://127.0.0.1:8501` with WebSocket file watching for `.app`, `.malloy`, and `.sql` files.

### Frontend HMR (when editing `packages/components`)

Run the backend on port `8501` in one terminal and Vite dev server in another:

```bash
# Terminal 1
dot-app dev ./examples --port 8501

# Terminal 2
cd packages/components
bun run dev
```

Vite proxies `/api` and `/ws` to `http://localhost:8501` (override with `DOT_APPS_API_URL`).

### Rebuilding the Bundled SPA

The Python package serves the compiled SPA from `python/dot_apps/static/`. After making frontend changes in `packages/components`, rebuild the bundle:

```bash
cd packages/components
bun run build:app-css
bunx vite build
```

(Equivalently, `bun run build` runs both `build:app-css` and `vite build`, and `bun run build:lib` builds the embeddable `@getdot/app-components` library under `dist-lib/`.)

---

## Running Tests & Workspace Checks

Run all three test suites and example validations before opening a pull request:

```bash
# 1. Python runtime, parser, connectors, auth, and CLI tests
pytest

# 2. Malloy semantic-layer engine tests
(cd packages/malloy-engine && npm test)

# 3. Vue 3 component & viewer shell unit tests
(cd packages/components && bun run test:unit)

# 4. Validate all example .app files (parser, SQL EXPLAIN, Malloy compile, Python AST)
dot-app validate ./examples

# 5. Verify workspace & toolchain health
dot-app doctor ./examples
```

---

## Pull Request Checklist

Before requesting review, please make sure:

- [ ] Your branch is up to date with `main` and focused on a single concern.
- [ ] All test suites pass (`pytest`, `packages/malloy-engine` `npm test`, `packages/components` `bun run test:unit`).
- [ ] `dot-app validate ./examples` and `dot-app doctor ./examples` succeed cleanly.
- [ ] New behavior includes unit/integration tests and updated documentation (`README.md` or `CHANGELOG.md` if user-facing).
- [ ] If you modified `packages/components`, you verified `bun run build` and `bun run build:lib` succeed without errors.
- [ ] Security-sensitive changes (Python sandbox, auth/RLS headers, SQL/Malloy connectors, uploads) preserve the boundaries documented in [SECURITY.md](SECURITY.md).

---

## Questions or Ideas?

- Open a [Bug Report](https://github.com/Snowboard-Software/dot-apps/issues/new?template=bug_report.yml) or [Feature Request](https://github.com/Snowboard-Software/dot-apps/issues/new?template=feature_request.yml).
- For security issues, please follow [SECURITY.md](SECURITY.md) rather than opening a public issue.
