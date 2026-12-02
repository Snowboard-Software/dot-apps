"""Standalone self-contained HTML export for Dot `.app` snapshots."""

from __future__ import annotations

import html
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from dot_apps import __version__
from dot_apps.parser.json_utils import to_jsonable
from dot_apps.runtime.engine import LoadedApp

STATIC_STANDALONE_DIR = Path(__file__).resolve().parent / "static" / "standalone"

_CLOSE_SCRIPT_RE = re.compile(r"</script", re.IGNORECASE)
_CLOSE_STYLE_RE = re.compile(r"</style", re.IGNORECASE)

_FALLBACK_CSS = """
:root { color-scheme: light; }
body {
  margin: 0;
  font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: #fafafa;
  color: #111827;
  line-height: 1.5;
}
.dot-static-wrap {
  max-width: 1120px;
  margin: 0 auto;
  padding: 2rem 1.5rem 3rem;
}
.dot-static-header {
  border-bottom: 1px solid #e5e7eb;
  padding-bottom: 1rem;
  margin-bottom: 1.5rem;
}
.dot-static-header h1 { margin: 0 0 0.25rem; font-size: 1.625rem; font-weight: 650; }
.dot-static-meta { font-size: 0.8125rem; color: #6b7280; }
.dot-static-notice {
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  color: #1e3a8a;
  border-radius: 0.5rem;
  padding: 0.75rem 1rem;
  font-size: 0.875rem;
  margin-bottom: 1.5rem;
}
.dot-static-card {
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 0.5rem;
  padding: 1rem 1.25rem;
  margin-bottom: 1rem;
  overflow-x: auto;
}
.dot-static-card h2 { margin: 0 0 0.5rem; font-size: 1rem; font-weight: 600; }
.dot-static-card table { width: 100%; border-collapse: collapse; font-size: 0.8125rem; }
.dot-static-card th, .dot-static-card td {
  text-align: left;
  padding: 0.4rem 0.6rem;
  border-bottom: 1px solid #f3f4f6;
}
.dot-static-card th { font-weight: 600; color: #374151; background: #f9fafb; }
""".strip()

_FALLBACK_JS = """
(function () {
  var bundle = window.__DOT_APP_STATIC_BUNDLE__;
  var root = document.getElementById("app");
  if (!bundle || !root) return;
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  var wrap = el("div", "dot-static-wrap");
  var header = el("div", "dot-static-header");
  header.appendChild(el("h1", "", bundle.title || bundle.appId || "Dot App Snapshot"));
  header.appendChild(
    el("div", "dot-static-meta", "Exported " + (bundle.exportedAt || "") + " · Dot Apps v" + (bundle.version || ""))
  );
  wrap.appendChild(header);

  var notice = el(
    "div",
    "dot-static-notice",
    "Standalone viewer assets were not bundled in this build; displaying embedded dataset snapshot."
  );
  wrap.appendChild(notice);

  var datasets = bundle.datasets || {};
  Object.keys(datasets).forEach(function (name) {
    var ds = datasets[name] || {};
    var card = el("div", "dot-static-card");
    card.appendChild(el("h2", "", name + " (" + (ds.row_count || 0) + " rows)"));
    var rows = Array.isArray(ds.rows) ? ds.rows.slice(0, 50) : [];
    var cols = Array.isArray(ds.columns) ? ds.columns.map(function (c) { return c.name; }) : [];
    if (rows.length && cols.length) {
      var table = el("table");
      var thead = el("thead");
      var trH = el("tr");
      cols.forEach(function (c) { trH.appendChild(el("th", "", c)); });
      thead.appendChild(trH);
      table.appendChild(thead);
      var tbody = el("tbody");
      rows.forEach(function (row) {
        var tr = el("tr");
        cols.forEach(function (c) {
          var v = row[c];
          tr.appendChild(el("td", "", v === null || v === undefined ? "" : v));
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      card.appendChild(table);
    } else if (ds.error) {
      card.appendChild(el("p", "", "Error: " + ds.error));
    } else {
      card.appendChild(el("p", "dot-static-meta", "No rows returned."));
    }
    wrap.appendChild(card);
  });

  root.innerHTML = "";
  root.appendChild(wrap);
})();
""".strip()


def serialize_safe_inline_json(payload: Any) -> str:
    """Serialize `payload` to JSON safe for embedding inside an inline HTML `<script>` tag.

    Escapes `</` -> `\\u003c/` and `<!--` -> `\\u003c!--` (plus JS line separators U+2028/U+2029)
    so user data containing `</script>` can never break out of the script element while
    remaining 100% valid JSON and JavaScript.
    """
    raw = json.dumps(to_jsonable(payload), ensure_ascii=False, allow_nan=False)
    return (
        raw.replace("</", "\\u003c/")
        .replace("<!--", "\\u003c!--")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def build_static_bundle(
    loaded: LoadedApp,
    *,
    datasets: dict[str, Any],
    artifacts: dict[str, Any],
    param_values: dict[str, Any] | None = None,
    exported_at: str | None = None,
) -> dict[str, Any]:
    """Assemble the `window.__DOT_APP_STATIC_BUNDLE__` payload."""
    shell = {
        "id": loaded.entry.app_id,
        "title": loaded.entry.title,
        "rel_path": loaded.entry.rel_path,
        "has_lock": loaded.lock is not None,
        "document": loaded.document.model_dump(mode="json"),
        "parse_errors": [e.model_dump(mode="json") for e in loaded.parse_errors],
    }
    return {
        "version": __version__,
        "exportedAt": exported_at or datetime.now(timezone.utc).isoformat(),
        "appId": loaded.entry.app_id,
        "title": loaded.entry.title,
        "shell": shell,
        "datasets": datasets,
        "artifacts": artifacts,
        "paramValues": dict(param_values or {}),
    }


def build_static_html(
    loaded: LoadedApp,
    *,
    datasets: dict[str, Any],
    artifacts: dict[str, Any],
    param_values: dict[str, Any] | None = None,
    standalone_dir: Path | None = None,
    exported_at: str | None = None,
) -> str:
    """Render a single self-contained HTML report with embedded bundle + standalone viewer."""
    bundle = build_static_bundle(
        loaded,
        datasets=datasets,
        artifacts=artifacts,
        param_values=param_values,
        exported_at=exported_at,
    )
    safe_bundle_json = serialize_safe_inline_json(bundle)
    safe_title = html.escape(loaded.entry.title or loaded.entry.app_id or "Dot App", quote=True)

    assets_dir = (standalone_dir or STATIC_STANDALONE_DIR).resolve()
    js_path = assets_dir / "static-viewer.js"
    css_path = assets_dir / "static-viewer.css"

    if js_path.is_file():
        viewer_js = _CLOSE_SCRIPT_RE.sub(r"<\\/script", js_path.read_text(encoding="utf-8"))
        viewer_css = (
            _CLOSE_STYLE_RE.sub(r"<\\/style", css_path.read_text(encoding="utf-8"))
            if css_path.is_file()
            else ""
        )
        # If the standalone bundle uses ES module syntax, load with type="module"; IIFE bundles use classic <script>.
        is_esm = bool(re.search(r"(?:^|\n)\s*(?:import|export)\b|\bimport\.meta\b", viewer_js[:2000]))
        script_open = '<script type="module">' if is_esm else "<script>"
    else:
        viewer_js = _FALLBACK_JS
        viewer_css = _FALLBACK_CSS
        script_open = "<script>"

    style_block = f"  <style>\n{viewer_css}\n  </style>\n" if viewer_css else ""

    return (
        "<!doctype html>\n"
        '<html lang="en">\n'
        "<head>\n"
        '  <meta charset="utf-8" />\n'
        '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n'
        f"  <title>{safe_title}</title>\n"
        '  <meta name="generator" content="dot-apps static export" />\n'
        f"{style_block}"
        "</head>\n"
        "<body>\n"
        '  <div id="app"></div>\n'
        f"  <script>window.__DOT_APP_STATIC_BUNDLE__ = {safe_bundle_json};</script>\n"
        f"  {script_open}\n{viewer_js}\n  </script>\n"
        "</body>\n"
        "</html>\n"
    )
