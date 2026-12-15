# Configuration, Security & Environment Variables

This guide covers `connections.yaml`, Malloy configuration, optional warehouse drivers, the 3-tier Python security policy, Row-Level Security (RLS), and every runtime environment variable.

---

## `connections.yaml`

Place `connections.yaml` at your workspace root. Dot Apps walks upward automatically from any nested `.app` directory to locate it, and resolves relative DuckDB/Malloy paths against the workspace root. Environment variable interpolation supports both `${ENV_VAR}` and `${ENV_VAR:-default}`.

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

  bq_analytics:
    type: bigquery
    project: my-gcp-project
    credentials_path: ${GOOGLE_APPLICATION_CREDENTIALS}

  sf_prod:
    type: snowflake
    account: ${SNOWFLAKE_ACCOUNT}
    user: ${SNOWFLAKE_USER}
    password: ${SNOWFLAKE_PASSWORD}
    warehouse: ANALYTICS_WH
    database: PROD
    schema: PUBLIC

  ch_events:
    type: clickhouse
    host: ${CLICKHOUSE_HOST}
    port: 8443
    user: ${CLICKHOUSE_USER}
    password: ${CLICKHOUSE_PASSWORD}
    database: events

  malloy_prod:
    type: malloy
    model_dir: malloy
    config_file: malloy/malloy-config.json
```

**Workspace conventions:**
- Set a file-level default connection in `<head>` with `<meta name="connection" content="warehouse"/>` (or inherit it workspace-wide from `_defaults.app`).
- Sibling `{app_stem}.assets/` directories match Dot Cloud's asset convention and serve pre-rendered `*.chart.json` artifacts and static images automatically.
- Run `dot-app doctor ./my-apps` to verify every connection, Malloy config file, and required environment variable.

---

## Malloy Configuration

SQL, Python, Plotly, Narrative, Deck, and Lockfile apps work as soon as `dot-apps` is installed. Literal `<query type="malloy">` uses **Node 20+** with `packages/malloy-engine` (pre-installed in the official Docker image; in a source checkout run `npm ci` in `packages/malloy-engine`, or point to it via `DOT_APPS_MALLOY_ENGINE_DIR` / `MALLOY_ENGINE_URL`).

Configure Malloy connections in `malloy/malloy-config.json`:

```json
{
  "connections": {
    "duckdb": {
      "is": "duckdb",
      "workingDirectory": "."
    }
  }
}
```

- **Dot Cloud `project.json` auto-bridge:** If your workspace contains a Dot Cloud `malloy/project.json` without a `malloy-config.json`, Dot Apps automatically synthesizes the Malloy connection config from matching entries in `connections.yaml`.
- **Remote `malloy-engine`:** When `MALLOY_ENGINE_URL` is omitted, Dot Apps spawns its local `malloy-engine` subprocess on `127.0.0.1`. For a separate non-loopback `malloy-engine` service, set both `MALLOY_ENGINE_URL` and `MALLOY_ENGINE_TOKEN` (validated via constant-time `X-Engine-Token` comparison).

---

## Optional Warehouse & Auth Drivers

Install only the extras you need, from the GitHub release since `dot-apps` is not on PyPI yet. If you installed with `uv tool install` (the README quickstart), reinstall with every extra in one command: each `uv tool install` replaces the tool's environment, so a later one with fewer extras removes the others.

```bash
uv tool install "dot-apps[postgres,bigquery,snowflake,clickhouse,oidc] @ https://github.com/Snowboard-Software/dot-apps/releases/download/v0.1.2/dot_apps-0.1.2-py3-none-any.whl"
```

Inside a virtual environment, use pip:

```bash
pip install "dot-apps[postgres,bigquery,snowflake,clickhouse,oidc] @ https://github.com/Snowboard-Software/dot-apps/releases/download/v0.1.2/dot_apps-0.1.2-py3-none-any.whl"
```

| Extra | Enables |
| --- | --- |
| `postgres` | PostgreSQL connections (`type: postgres`) |
| `bigquery` | Google BigQuery connections (`type: bigquery`) |
| `snowflake` | Snowflake connections (`type: snowflake`) |
| `clickhouse` | ClickHouse connections (`type: clickhouse`) |
| `oidc` | Built-in OIDC login (`--auth oidc` / `DOT_APPS_AUTH=oidc`) |

---

## Python Execution Security (3-Tier Policy)

`<query type="python">` runs with a defense-in-depth 3-tier execution policy (see [SECURITY.md](../SECURITY.md) for the complete threat model, container guidance, and file-upload isolation guarantees):

1. **Default (`--python-sandbox=subprocess`):** Persistent warm stripped-env worker pool (~5–90ms updates). Warehouse credentials (`DATABASE_URL`, `SNOWFLAKE_PASSWORD`, `AWS_SECRET_ACCESS_KEY`, `BIGQUERY_CREDENTIALS_JSON`, `DOT_APPS_SESSION_SECRET`, etc.) are **never** passed into Python code unless explicitly allowlisted with `--python-env VAR`. Typed filter `params` pass via JSON, DataFrames exchange via Feather/Parquet (with JSON fallback for mixed-type columns) in an isolated per-run temp dir, and hard wall-clock timeouts + RSS recycling apply automatically. Works across macOS, Linux, Windows, Cloud Run, ECS, and Kubernetes.
2. **Hardened multi-team (`--python-sandbox=bwrap`):** Linux Bubblewrap isolation (`--unshare-all`, no outbound network, minimal read-only mounts of OS/Python prefixes, writable per-run workdir) for hosting untrusted or multi-team authored apps on Linux hosts.
3. **Strict BI (`--no-python` / `--python-sandbox=disabled`):** Completely disables `<query type="python">` execution for SQL/Malloy-only deployments.

---

## Row-Level Security (RLS) & Viewer Identity

Built-in `--auth proxy` (Cloudflare Access, GCP IAP, OAuth2-Proxy, Pomerium) and `--auth oidc` map the authenticated viewer's identity into server-enforced `${user_email}` and `${attr.<name>}` filter defaults:

- Viewer-bound filters are **locked by default** unless explicitly marked `editable="true"`.
- Viewer-bound values are pinned server-side on every query and option source that references them; synthesized dropdowns fail closed if the enforced scope cannot be applied.
- Query caches and `<filter type="file">` uploads are isolated per viewer (`owner_key`).
- Query authors must reference viewer-bound filters in their SQL/Malloy `WHERE` clauses (or pair them with warehouse-level RLS).
- To test RLS locally without a proxy or OIDC provider, set `DOT_APPS_DEV_USER_EMAIL` and `DOT_APPS_DEV_ATTR_*` while running in `--auth none` mode.

---

## Authentication, RLS & Runtime Environment Variables

| Variable | Mode / Scope | Description |
| --- | --- | --- |
| `DOT_APPS_AUTH` | Auth (`none` \| `proxy` \| `oidc`) | Selects authentication mode for `dot-app serve` (default `none`). |
| `DOT_APPS_AUTH_EMAIL_HEADER` | `proxy` auth | Request header supplying the authenticated user's email (default `X-Forwarded-Email`; also falls back to `Cf-Access-Authenticated-User-Email` and `X-Goog-Authenticated-User-Email`). |
| `DOT_APPS_AUTH_GROUPS_HEADER` | `proxy` auth | Request header supplying comma-separated groups (default `X-Forwarded-Groups`). |
| `DOT_APPS_AUTH_ATTR_PREFIX` | `proxy` auth | Header prefix mapped into `${attr.<name>}` RLS attributes (default `X-Forwarded-Attr-`). |
| `DOT_APPS_OIDC_ISSUER` | `oidc` auth | OIDC discovery issuer URL (e.g. `https://accounts.google.com`). Requires the `oidc` extra. |
| `DOT_APPS_OIDC_CLIENT_ID` | `oidc` auth | OAuth2 / OIDC client ID. |
| `DOT_APPS_OIDC_CLIENT_SECRET` | `oidc` auth | OAuth2 / OIDC client secret. |
| `DOT_APPS_SESSION_SECRET` | `oidc` auth | Secret key used to sign OIDC session cookies (required when `DOT_APPS_AUTH=oidc`). |
| `DOT_APPS_DEV_USER_EMAIL` | Local RLS (`none` auth) | Simulates `${user_email}` locally without a reverse proxy or OIDC provider. |
| `DOT_APPS_DEV_ATTR_*` | Local RLS (`none` auth) | Simulates `${attr.<name>}` locally (e.g. `DOT_APPS_DEV_ATTR_REGION=EMEA` sets `${attr.region}`; comma-separated values become lists). |
| `DOT_APPS_PYTHON_SANDBOX` | Runtime | Default Python sandbox mode for `dot-app serve` (`subprocess` \| `bwrap` \| `disabled`). |
| `DOT_APPS_CACHE_DIR` | Runtime | Directory for persistent on-disk query cache and per-viewer state (defaults to `<apps_root>/.dot-apps-cache`). |
| `DOT_URL` | Dot Cloud | Optional Dot Cloud base URL (e.g. `https://app.getdot.ai`) enabling context-aware **Ask Dot** handoff in `dot-app serve`. |
| `DOT_APPS_MALLOY_ENGINE_DIR` | Malloy | Optional path to a custom local `malloy-engine` directory. |
| `MALLOY_ENGINE_URL` | Malloy | External Malloy engine base URL (when omitted, `dot-apps` auto-spawns its bundled local `malloy-engine`). |
| `MALLOY_ENGINE_TOKEN` | Malloy | Shared secret sent in `X-Engine-Token` when connecting to a remote/non-loopback `malloy-engine`. |
| `DATABASE_URL` | Connections | Standard Postgres DSN referenced as `${DATABASE_URL}` in `connections.yaml`, `malloy-config.json`, and `docker-compose.yml`. |

---

**Next:** [Deployment & Embedding](deployment.md) · [CLI Reference](cli.md) · [Authoring Guide](authoring.md) · [Back to README](../README.md)
