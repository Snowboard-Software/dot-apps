# Self-Hosting, Static Site Deployment & Embedding

Dot Apps can be self-hosted as a live container/server behind your existing auth proxy, exported as a zero-backend static site (e.g. GitHub Pages), or embedded inside any Vue 3 web portal via `@getdot/app-components`.

---

## Docker & Docker Compose

The official container image (`ghcr.io/snowboard-software/dot-apps:latest`) includes Python, Node 20+, `malloy-engine`, and `bubblewrap` pre-installed.

### Minimal Dockerfile

```dockerfile
FROM ghcr.io/snowboard-software/dot-apps:latest
COPY ./apps /workspace/apps
COPY ./connections.yaml /workspace/apps/connections.yaml
```

### Docker Compose

Run the included [docker-compose.yml](../docker-compose.yml) locally (mounts `./examples` read-only at `/workspace/apps:ro` with a `/healthz` healthcheck):

```bash
docker compose up --build
```

To install optional warehouse or OIDC drivers at image build time, set the `DOT_APPS_EXTRAS` build arg (e.g. `DOT_APPS_EXTRAS="postgres,oidc"`).

---

## Google Cloud Run + GCP IAP

Deploy directly to Cloud Run and pair it with **GCP Identity-Aware Proxy (IAP)** or an authenticating load balancer:

```bash
gcloud run deploy dot-apps \
  --image ghcr.io/snowboard-software/dot-apps:latest \
  --port 8501 \
  --set-env-vars DOT_APPS_AUTH=proxy \
  --no-allow-unauthenticated
```

In `--auth proxy` mode, Dot Apps automatically reads `X-Goog-Authenticated-User-Email` (as well as `Cf-Access-Authenticated-User-Email` and `X-Forwarded-Email`) and enforces viewer-bound `${user_email}` / `${attr.*}` RLS filters.

---

## Reverse Proxy (`--auth proxy`)

When deploying behind **Cloudflare Access**, **GCP IAP**, **OAuth2-Proxy**, **Pomerium**, Envoy, or NGINX `auth_request`:

1. Set `DOT_APPS_AUTH=proxy` (or pass `--auth proxy` to `dot-app serve`).
2. Ensure your proxy **strips and overwrites** client-supplied `X-Forwarded-Email`, `X-Forwarded-Groups`, `X-Forwarded-Attr-*`, `Cf-Access-Authenticated-User-Email`, and `X-Goog-Authenticated-User-Email` headers before forwarding requests.
3. Keep `dot-app serve` on `127.0.0.1` or a private VPC/pod network unreachable from the public internet.

```bash
dot-app serve ./apps \
  --host 127.0.0.1 \
  --port 8501 \
  --auth proxy \
  --python-env PUBLIC_API_BASE \
  --dot-url https://app.getdot.ai
```

If you do not run an authenticating reverse proxy, use built-in **`--auth oidc`** with the `oidc` extra ([Optional Warehouse & Auth Drivers](configuration.md#optional-warehouse--auth-drivers)) and a high-entropy `DOT_APPS_SESSION_SECRET` over HTTPS. See [SECURITY.md](../SECURITY.md) and [Configuration & Security](configuration.md) for the full trust model and env var reference.

---

## Static Site & GitHub Pages Deployment

For scheduled executive snapshots, public analytical reports, or zero-infrastructure internal portals, export an entire `.app` workspace into a static site:

```bash
dot-app export ./apps -o ./site
```

The generated `./site` folder contains a single self-contained `index.html` (plus `.nojekyll`) bundling the navigable gallery, `#/app/<id>` hash-routed app views, embedded datasets and charts, and viewer assets — ready for **GitHub Pages**, **Cloudflare Pages**, **Netlify**, or **S3/GCS** with zero running server.

### Example: Publish to GitHub Pages on Schedule & Push

```yaml
name: Build & Publish Dot Apps Site

on:
  push:
    branches: [main]
  schedule:
    - cron: "0 7 * * 1-5"   # Refresh every weekday at 07:00 UTC
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"
      - run: pip install https://github.com/Snowboard-Software/dot-apps/releases/download/v0.1.2/dot_apps-0.1.2-py3-none-any.whl
      - run: dot-app validate --execute ./apps
      - run: dot-app export ./apps -o ./site
      - uses: actions/upload-pages-artifact@v3
        with:
          path: ./site

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

For single-report distribution (email attachments, Slack drops, or archival), export an individual `.app` to standalone HTML, JSON, or headless PDF:

```bash
dot-app export ./apps/revenue.app -o report.html --filter region=EMEA
dot-app export ./apps/revenue.app -o report.pdf --filter region=EMEA
```

---

## Embedding `@getdot/app-components`

Embed live Dot Apps inside any existing Vue 3 portal or internal tool using the standalone `@getdot/app-components` package. It is not on npm yet, so install it from the GitHub release:

```bash
npm install https://github.com/Snowboard-Software/dot-apps/releases/download/v0.1.2/getdot-app-components-0.1.2.tgz
```

Install `DotAppsPlugin` on your Vue app before mounting; without it `<DotApp>` renders nothing:

```js
import { createApp } from "vue";
import { DotAppsPlugin } from "@getdot/app-components";
import "@getdot/app-components/style.css";
import App from "./App.vue";

createApp(App).use(DotAppsPlugin).mount("#app");
```

Mount `<DotApp>` pointed at your self-hosted `dot-app serve` backend:

```vue
<script setup>
import { DotApp } from "@getdot/app-components";

const onLoaded = ({ appId, title }) => console.log("loaded", appId, title);
const onStateChange = ({ paramValues }) => console.log("filters", paramValues);
const onActionCompleted = (result) => console.log("action", result);
</script>

<template>
  <DotApp
    app-id="01_malloy_revenue"
    base-url="https://apps.internal.example.com"
    :sync-url="true"
    :show-dev-overlay="false"
    :show-toasts="true"
    @loaded="onLoaded"
    @state-change="onStateChange"
    @action-completed="onActionCompleted"
  />
</template>
```

### Key `<DotApp>` Props & Exports

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `app-id` | `String` | *(required)* | App slug/ID exposed by `dot-app serve`. |
| `base-url` | `String` | `""` | Base URL of the `dot-app serve` server (same-origin when omitted). |
| `sync-url` | `Boolean` | `false` | Sync active filter state to browser query parameters. |
| `show-dev-overlay` | `Boolean` | `true` | Show inline line-number parse/dev error overlay. |
| `show-toasts` | `Boolean` | `true` | Render toast notifications from `set_message(...)` action queries. |

`@getdot/app-components` also exports `AppShell`, `GalleryHome`, `DashboardRenderer`, `NativeChart`, `NativeTable`, `PlotlyChart`, `DotFilterBar`, `DotMarkdown`, `useStandaloneRuntime`, and `DotAppsPlugin` (see [packages/components/src/lib.js](../packages/components/src/lib.js)).

---

**Next:** [Authoring Guide](authoring.md) · [CLI Reference](cli.md) · [Configuration & Security](configuration.md) · [Back to README](../README.md)
