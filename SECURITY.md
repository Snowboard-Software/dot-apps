# Security Policy

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

If you believe you have found a security issue in Dot Apps (`dot-apps`, `malloy-engine`, or `@getdot/app-components`), report it privately via either:

1. **Email:** [security@getdot.ai](mailto:security@getdot.ai)
2. **GitHub Security Advisories:** [Report a vulnerability privately](https://github.com/Snowboard-Software/dot-apps/security/advisories/new)

Please include:
- A clear description of the vulnerability and potential impact.
- Minimal reproduction steps (and a minimal `.app` file or curl command if applicable).
- Your `dot-app --version`, OS, auth mode (`--auth`), and Python sandbox mode (`--python-sandbox`).

We aim to acknowledge reports within **48 hours** and coordinate a fix and disclosure timeline with you before publishing details.

### Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

---

## Security Architecture & Trust Boundaries

Dot Apps is designed to be safely self-hosted across internal BI teams and multi-team environments. Operators should understand the four security boundaries below when deploying `dot-app serve`.

### 1. Three-Tier Python Execution Boundary (`<query type="python">`)

Dot Apps supports three explicit execution policies so you can match isolation strength to your threat model:

| Mode | Flag | Isolation Model | Intended Threat Model |
| --- | --- | --- | --- |
| **Warm stripped-env pool** *(default)* | `--python-sandbox=subprocess` | Persistent worker processes pre-load `numpy`/`pandas`/`pyarrow`/`plotly` for ~5–90ms execution. Worker environments are strictly stripped to safe runtime keys (`PATH`, `LANG`, `LC_*`, `TZ`, `VIRTUAL_ENV`, etc.) — warehouse credentials (`DATABASE_URL`, `SNOWFLAKE_PASSWORD`, `BIGQUERY_CREDENTIALS_JSON`, `DOT_APPS_SESSION_SECRET`, etc.) are **never** inherited unless explicitly allowlisted via `--python-env VAR`. Each run gets a fresh `globals` dict, an isolated per-run temp directory (`DOT_APPS_WORK_DIR`, `HOME`, `TMPDIR`), CPU/memory `rlimit` caps, bounded concurrency, and hard wall-clock timeouts with `SIGKILL` + worker respawn. | **Trusted-author internal workspaces.** Prevents accidental credential leakage and runaway queries, but is **not** a kernel-level sandbox against malicious Python authors. |
| **Linux Bubblewrap** | `--python-sandbox=bwrap` | Cold-spawned inside Linux Bubblewrap (`bwrap`) with `--unshare-all` (no outbound network or host namespaces), minimal read-only mounts of only the OS/Python interpreter prefixes and the `dot_apps` runner SDK (never mounting `/`, `$HOME`, or the app workspace root), stripped environment, `/tmp` tmpfs, and an isolated writable per-run working directory. | **Untrusted or multi-team authored apps** on Linux hosts/containers (requires `bubblewrap` installed; included in the official Docker image). |
| **Disabled** | `--no-python` (or `--python-sandbox=disabled`) | Refuses all `<query type="python">` execution cleanly at runtime. | **Strict SQL/Malloy-only BI deployments** where arbitrary Python execution is not permitted. |

> **Recommendation:** Only pass `--python-env VAR` for non-sensitive configuration (such as public API base URLs or feature flags). Never allowlist database passwords or session signing keys.

#### Running `--python-sandbox=bwrap` on Linux hosts vs. inside Docker / Kubernetes

Bubblewrap (`bwrap --unshare-all --proc /proc`) creates unprivileged Linux user, PID, network, and mount namespaces and mounts a fresh `/proc` for each Python execution:

- **Linux hosts / VMs (recommended for `bwrap`):** Works directly when unprivileged user namespaces are enabled on the host kernel (`kernel.unprivileged_userns_clone=1` on kernels that expose it; on Ubuntu 24.04+ allow `bwrap` through AppArmor or set `kernel.apparmor_restrict_unprivileged_userns=0`).
- **Docker / Kubernetes containers:** Docker's default seccomp/AppArmor profiles and masked `/proc` subpaths block both `unshare(CLONE_NEWUSER)` and mounting a nested `/proc` inside the container (`Can't mount proc on /newroot/proc: Operation not permitted`). Running `--python-sandbox=bwrap` inside Docker requires explicitly granting nested mount/namespace permissions such as `--security-opt apparmor=unconfined --security-opt seccomp=unconfined --cap-add SYS_ADMIN` (which elevates the container's own privileges).
- **Recommended container policy & verification:** In Docker, Kubernetes, or serverless container platforms where nested `/proc` mounts are blocked or adding `SYS_ADMIN` is undesirable, rely on the container/pod itself as the OS sandbox (non-root user, `:ro` workspace volume, network policy, CPU/memory limits) and run Dot Apps with `--python-sandbox=subprocess` (default) or `--no-python`. Always verify `--python-sandbox=bwrap` on your target Linux host/cluster with a smoke test (`dot-app run ...` on a Python query) before enabling it in production.

---

### 2. Reverse-Proxy Authentication Header Trust Model (`--auth proxy`)

When running `dot-app serve --auth proxy` (or `DOT_APPS_AUTH=proxy`), Dot Apps extracts the authenticated viewer's identity and Row-Level Security (RLS) attributes from HTTP headers:

- Email: `X-Forwarded-Email` (default; also falls back to `Cf-Access-Authenticated-User-Email` and `X-Goog-Authenticated-User-Email`, or a custom `DOT_APPS_AUTH_EMAIL_HEADER`)
- Groups: `X-Forwarded-Groups` (`DOT_APPS_AUTH_GROUPS_HEADER`)
- Custom RLS attributes (`${attr.<name>}`): headers prefixed with `X-Forwarded-Attr-` (`DOT_APPS_AUTH_ATTR_PREFIX`)

> **CRITICAL:** In `--auth proxy` mode, Dot Apps **blindly trusts** these headers from the incoming HTTP request.
> - **Never** expose `dot-app serve --auth proxy` directly to the public internet or an untrusted network.
> - Always deploy behind a trusted authenticating reverse proxy (Cloudflare Access, GCP IAP, OAuth2-Proxy, Pomerium, Envoy, or NGINX `auth_request`) that **strips and overwrites** any client-supplied `X-Forwarded-*`, `Cf-Access-*`, and `X-Goog-*` headers before forwarding requests to Dot Apps.
> - Bind Dot Apps to `127.0.0.1` or a private VPC/pod network reachable only from the proxy.

If you do not have an authenticating proxy in front of Dot Apps, use **`--auth oidc`** with a high-entropy `DOT_APPS_SESSION_SECRET` served over HTTPS.

---

### 3. DuckDB & Malloy Workspace Path Confinement

- **DuckDB:** Relative database paths in `connections.yaml` resolve against the workspace/config root, and each query sets DuckDB's `file_search_path` to the workspace directory. Set `read_only: true` on file-backed DuckDB connections in production and mount your apps volume read-only (`:ro`) in Docker/Kubernetes whenever write access is unnecessary. Do not place host secrets inside the workspace directory readable by DuckDB file functions (e.g. `read_csv_auto`).
- **Malloy engine (`malloy-engine`):** Runs as a privileged local Node.js subprocess bound strictly to loopback (`127.0.0.1`) by default. If you run `malloy-engine` as a separate service on a non-loopback interface (`MALLOY_ENGINE_HOST=0.0.0.0`), the server refuses to start unless `MALLOY_ENGINE_TOKEN` is set, and validates `X-Engine-Token` on every route except `/health` using constant-time SHA-256 comparison (`timingSafeEqual`).

---

### 4. File Upload Isolation (`<filter type="file">`)

Uploaded files from `<filter type="file">` are isolated by design:

- **Size limit:** Uploads are capped at **50 MiB** (`MAX_UPLOAD_BYTES`).
- **Filename sanitization:** Control characters and POSIX/Windows path separators are stripped; files are written under random UUID filenames (`<uuid><ext>`) using a strict alphanumeric extension allowlist (non-matching extensions fall back to `.dat`).
- **Per-viewer ownership isolation:** Every upload record is bound to the uploading viewer's normalized `owner_key` (`user:<email>` or a SHA-256 digest of groups/attributes). Subsequent queries and downloads reject cross-viewer access.
- **Automatic expiry:** Uploads expire automatically after their TTL (default 1 hour) and stale files on disk are swept on startup.
