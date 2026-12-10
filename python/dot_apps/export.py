"""Standalone self-contained HTML export for Dot `.app` snapshots."""

from __future__ import annotations

import base64
import contextlib
import html
import json
import mimetypes
import re
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from dot_apps import __version__
from dot_apps.connectors import ConnectionsRegistry, close_sql_pools
from dot_apps.parser.json_utils import to_jsonable
from dot_apps.python_runner import shutdown_python_pool
from dot_apps.runtime.engine import (
    AppRuntimeEngine,
    LoadedApp,
    _load_sibling_chart_artifacts_detailed,
    format_compiled_sql,
    resolve_confined_asset_root,
    serialize_app_entry,
    validate_plotly_figure,
)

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
  var pageTitle = (bundle.config && bundle.config.title) || bundle.title || bundle.appId || "Dot App Snapshot";
  var exportedAt = (bundle.config && bundle.config.exported_at) || bundle.exportedAt || "";
  header.appendChild(el("h1", "", pageTitle));
  header.appendChild(
    el("div", "dot-static-meta", "Exported " + exportedAt + " · Dot Apps v" + (bundle.version || ""))
  );
  wrap.appendChild(header);

  var notice = el(
    "div",
    "dot-static-notice",
    "Standalone viewer assets were not bundled in this build; displaying embedded dataset snapshot."
  );
  wrap.appendChild(notice);

  function renderDatasets(container, datasets) {
    Object.keys(datasets || {}).forEach(function (name) {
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
      container.appendChild(card);
    });
  }

  if (bundle.mode === "gallery" && Array.isArray(bundle.apps)) {
    var appsData = bundle.apps_data || {};
    bundle.apps.forEach(function (meta) {
      var sec = el("div", "dot-static-card");
      sec.appendChild(el("h2", "", meta.title || meta.id));
      if (meta.description) sec.appendChild(el("p", "dot-static-meta", meta.description));
      var entry = appsData[meta.id] || {};
      renderDatasets(sec, entry.datasets || {});
      wrap.appendChild(sec);
    });
  } else {
    renderDatasets(wrap, bundle.datasets || {});
  }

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
    raw = json.dumps(to_jsonable(payload, default=str), ensure_ascii=False, allow_nan=False)
    return (
        raw.replace("</", "\\u003c/")
        .replace("<!--", "\\u003c!--")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


_MD_BQ_PREFIX_RE = re.compile(r"^(?P<bq>(?:[ \t]*>[ \t]*)*)")
_MD_REF_DEF_RE = re.compile(
    r"""^(?P<bq>(?:[ \t]*>[ \t]*)*)"""
    r"""(?P<prefix>[ \t]{0,3}\[(?:\\.|[^\]\\\n])+\]:[ \t]*)"""
    r"""(?P<dest><(?P<angle_url>(?:\\.|[^>\\\n])+)>|(?P<bare_url>[^\s<>]+))"""
    r"""(?P<suffix>(?:[ \t]+(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\((?:\\.|[^()\\\n])*\)))?[ \t]*)$"""
)
_MD_REF_LABEL_ONLY_RE = re.compile(
    r"""^(?P<bq>(?:[ \t]*>[ \t]*)*)"""
    r"""(?P<prefix>[ \t]{0,3}\[(?:\\.|[^\]\\\n])+\]:[ \t]*)$"""
)
_MD_REF_DEST_CONT_RE = re.compile(
    r"""^(?P<bq>(?:[ \t]*>[ \t]*)*)"""
    r"""(?P<indent>[ \t]*)"""
    r"""(?P<dest><(?P<angle_url>(?:\\.|[^>\\\n])+)>|(?P<bare_url>[^\s<>]+))"""
    r"""(?P<suffix>(?:[ \t]+(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\((?:\\.|[^()\\\n])*\)))?[ \t]*)$"""
)
_MD_FENCE_RE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})")


def _inline_markdown_reference_assets(
    md_text: str,
    app_path: Path,
    workspace_root: Path | None = None,
) -> str:
    """Inline local `assets/...` URLs inside Markdown reference-style link definitions.

    Supports single-line definitions, multi-line definitions with a newline + indentation
    between `[label]:` and the destination URL, optional titles, and optional leading
    blockquote prefixes (`>`), while skipping fenced code blocks.
    """
    lines = md_text.splitlines(keepends=True)
    out: list[str] = []
    fence_char: str | None = None
    fence_len = 0
    fence_bq_depth = 0
    idx = 0
    total = len(lines)

    while idx < total:
        line = lines[idx]
        stripped = line.rstrip("\r\n")
        line_ending = line[len(stripped) :]

        m_bq = _MD_BQ_PREFIX_RE.match(stripped)
        bq_prefix = m_bq.group("bq") if m_bq else ""
        bq_depth = bq_prefix.count(">")
        after_bq = stripped[len(bq_prefix) :]

        if fence_char is not None and bq_depth < fence_bq_depth:
            fence_char = None
            fence_len = 0
            fence_bq_depth = 0

        m_fence = _MD_FENCE_RE.match(after_bq)
        if m_fence:
            marker = m_fence.group(1)
            if fence_char is None:
                fence_char = marker[0]
                fence_len = len(marker)
                fence_bq_depth = bq_depth
            elif marker[0] == fence_char and len(marker) >= fence_len and after_bq[m_fence.end() :].strip() == "":
                fence_char = None
                fence_len = 0
                fence_bq_depth = 0
            out.append(line)
            idx += 1
            continue

        if fence_char is not None:
            out.append(line)
            idx += 1
            continue

        m_ref = _MD_REF_DEF_RE.match(stripped)
        if m_ref:
            raw_url = m_ref.group("angle_url") if m_ref.group("angle_url") is not None else m_ref.group("bare_url")
            uri = _resolve_asset_to_data_uri(raw_url or "", app_path, workspace_root)
            if uri is not None:
                out.append(f"{m_ref.group('bq')}{m_ref.group('prefix')}{uri}{m_ref.group('suffix')}{line_ending}")
                idx += 1
                continue

        m_label = _MD_REF_LABEL_ONLY_RE.match(stripped)
        if m_label and idx + 1 < total:
            next_line = lines[idx + 1]
            next_stripped = next_line.rstrip("\r\n")
            next_ending = next_line[len(next_stripped) :]
            m_cont = _MD_REF_DEST_CONT_RE.match(next_stripped)
            if m_cont and m_cont.group("bq").count(">") <= m_label.group("bq").count(">"):
                raw_url = (
                    m_cont.group("angle_url") if m_cont.group("angle_url") is not None else m_cont.group("bare_url")
                )
                uri = _resolve_asset_to_data_uri(raw_url or "", app_path, workspace_root)
                if uri is not None:
                    out.append(line)
                    out.append(
                        f"{m_cont.group('bq')}{m_cont.group('indent')}{uri}{m_cont.group('suffix')}{next_ending}"
                    )
                    idx += 2
                    continue

        out.append(line)
        idx += 1

    return "".join(out)


def _inline_markdown_assets(
    md_text: str,
    app_path: Path,
    workspace_root: Path | None = None,
) -> str:
    """Inline Markdown image links `![alt](assets/... "optional title")` and reference definitions into `data:` URIs.

    Supports optional `"..."`, `'...'`, or `(...)` titles after the destination URL as well as
    angle-bracket destinations `![alt](<assets/my image.jpg> "Title")`, balanced parens in URLs,
    and reference-style definitions `[label]: assets/image.jpg "Optional title"`.
    """
    out: list[str] = []
    n = len(md_text)
    i = 0
    while i < n:
        idx = md_text.find("![", i)
        if idx == -1:
            out.append(md_text[i:])
            break
        out.append(md_text[i:idx])

        # 1. Scan balanced alt text `[...]`
        j = idx + 2
        bracket_depth = 1
        while j < n and bracket_depth > 0:
            ch = md_text[j]
            if ch == "\\" and j + 1 < n:
                j += 2
                continue
            if ch == "[":
                bracket_depth += 1
            elif ch == "]":
                bracket_depth -= 1
            j += 1
        if bracket_depth != 0 or j >= n or md_text[j] != "(":
            out.append(md_text[idx : idx + 2])
            i = idx + 2
            continue

        open_paren = j  # index of '('
        k = open_paren + 1
        while k < n and md_text[k] in " \t\r\n":
            k += 1
        dest_token_start = k
        if k >= n:
            out.append(md_text[idx:])
            break

        # 2. Scan destination (either `<...>` or bare URL with balanced parens)
        if md_text[k] == "<":
            k += 1
            url_start = k
            while k < n and md_text[k] not in ">\n":
                if md_text[k] == "\\" and k + 1 < n:
                    k += 2
                    continue
                k += 1
            if k >= n or md_text[k] != ">":
                out.append(md_text[idx : open_paren + 1])
                i = open_paren + 1
                continue
            dest_url = md_text[url_start:k]
            k += 1  # consume '>'
            dest_token_end = k
        else:
            url_start = k
            paren_depth = 0
            while k < n:
                ch = md_text[k]
                if ch == "\\" and k + 1 < n:
                    k += 2
                    continue
                if ch in " \t\r\n":
                    break
                if ch == "(":
                    paren_depth += 1
                elif ch == ")":
                    if paren_depth == 0:
                        break
                    paren_depth -= 1
                k += 1
            dest_url = md_text[url_start:k]
            dest_token_end = k

        # 3. Skip whitespace and optional Markdown title (`"..."`, `'...'`, or `(...)`), then require `)`
        t = dest_token_end
        while t < n and md_text[t] in " \t\r\n":
            t += 1
        valid_close = -1
        if t < n and md_text[t] == ")":
            valid_close = t
        elif t < n and t > dest_token_end and md_text[t] in ('"', "'", "("):
            opener = md_text[t]
            closer = ")" if opener == "(" else opener
            t += 1
            while t < n:
                ch = md_text[t]
                if ch == "\\" and t + 1 < n:
                    t += 2
                    continue
                if ch == closer:
                    t += 1
                    break
                t += 1
            while t < n and md_text[t] in " \t\r\n":
                t += 1
            if t < n and md_text[t] == ")":
                valid_close = t

        if valid_close == -1:
            out.append(md_text[idx : open_paren + 1])
            i = open_paren + 1
            continue

        uri = _resolve_asset_to_data_uri(dest_url, app_path, workspace_root)
        if uri is not None:
            out.append(md_text[idx:dest_token_start])
            out.append(uri)
            out.append(md_text[dest_token_end : valid_close + 1])
        else:
            out.append(md_text[idx : valid_close + 1])
        i = valid_close + 1
    inlined_inline = "".join(out)
    return _inline_markdown_reference_assets(inlined_inline, app_path, workspace_root)


def _canonicalize_export_param_values(doc: Any, param_values: dict[str, Any] | None) -> dict[str, Any]:
    """Map unambiguous bare section filter names to their canonical `section.name` keys."""
    if not param_values:
        return {}
    params_defs = getattr(getattr(doc, "config", None), "params", None) or {}
    exact_keys = set(params_defs.keys())
    bare_to_qualified: dict[str, list[str]] = {}
    for key, pdef in params_defs.items():
        if getattr(pdef, "section", None) and getattr(pdef, "name", None):
            bare_to_qualified.setdefault(pdef.name, []).append(key)
    out: dict[str, Any] = {}
    for k, v in param_values.items():
        if k in exact_keys:
            out[k] = v
        elif k in bare_to_qualified and len(bare_to_qualified[k]) == 1:
            qual = bare_to_qualified[k][0]
            if qual not in param_values:
                out[qual] = v
        else:
            out[k] = v
    return out


_CSS_URL_ASSET_RE = re.compile(
    r"""url\(\s*(?P<quote>["']?)(?P<url>(?:\./)?assets/[^)"'\s]+)(?P=quote)\s*\)""",
    re.IGNORECASE,
)
_SRCSET_ASSET_RE = re.compile(r"(?P<prefix>(?:^|,)\s*)(?P<url>(?:\./)?assets/[^\s,]+)")


def _resolve_asset_to_data_uri(
    raw_src: str,
    app_path: Path,
    workspace_root: Path | None = None,
) -> str | None:
    """Resolve a local `assets/<file>` reference to a base64 `data:` URI if found inside allowed asset roots.

    Strips any `?query` string and `#fragment` before looking up the file on disk.
    """
    raw = (raw_src or "").strip()
    if not raw:
        return None
    parts = urlsplit(raw)
    if parts.scheme or parts.netloc:
        return None
    src = parts.path.strip()
    if src.startswith("./"):
        src = src[2:]
    if not src.startswith("assets/"):
        return None
    rel_asset = unquote(src[len("assets/") :]).strip()
    if not rel_asset or rel_asset.startswith("/"):
        return None

    app_dir = app_path.resolve().parent
    ws_root = workspace_root.resolve() if workspace_root is not None else app_dir
    raw_roots = [
        app_dir / f"{app_path.stem}.assets",
        app_dir / "assets",
    ]
    if workspace_root is not None:
        ws_assets = ws_root / "assets"
        if ws_assets not in raw_roots:
            raw_roots.append(ws_assets)

    candidate_roots: list[Path] = []
    for raw_root in raw_roots:
        confined = resolve_confined_asset_root(raw_root, ws_root)
        if confined is not None and confined not in candidate_roots:
            candidate_roots.append(confined)

    target: Path | None = None
    for root in candidate_roots:
        try:
            cand = (root / rel_asset).resolve()
        except OSError:
            continue
        if cand.is_relative_to(root) and cand.is_file():
            target = cand
            break
    if target is None:
        return None
    try:
        raw_bytes = target.read_bytes()
    except OSError:
        return None
    mime, _ = mimetypes.guess_type(str(target))
    media_type = mime or "application/octet-stream"
    b64 = base64.b64encode(raw_bytes).decode("ascii")
    return f"data:{media_type};base64,{b64}"


def _inline_css_assets(
    css_text: str,
    app_path: Path,
    workspace_root: Path | None = None,
) -> str:
    """Inline `url(assets/...)` references inside CSS text into base64 `data:` URIs."""

    def _repl(m: re.Match[str]) -> str:
        uri = _resolve_asset_to_data_uri(m.group("url"), app_path, workspace_root)
        return f'url("{uri}")' if uri is not None else m.group(0)

    return _CSS_URL_ASSET_RE.sub(_repl, css_text)


def _inline_srcset_assets(
    srcset: str,
    app_path: Path,
    workspace_root: Path | None = None,
) -> str:
    """Inline `assets/...` URL candidates inside an HTML `srcset` attribute."""

    def _repl(m: re.Match[str]) -> str:
        uri = _resolve_asset_to_data_uri(m.group("url"), app_path, workspace_root)
        return f"{m.group('prefix')}{uri}" if uri is not None else m.group(0)

    return _SRCSET_ASSET_RE.sub(_repl, srcset)


def _inline_assets_in_node(
    node: dict[str, Any],
    app_path: Path,
    workspace_root: Path | None = None,
) -> None:
    """Recursively inline `assets/...` references in AST nodes as base64 `data:` URIs.

    Covers `<img src>`, `<source src>`, `<video poster>`, `srcset`, inline `style` attributes,
    `<style>` blocks, and Markdown image references.
    """
    tag = node.get("tag")
    attrs = node.get("attrs")
    if isinstance(attrs, dict):
        if tag in {"img", "source", "audio", "video"} and isinstance(attrs.get("src"), str):
            data_uri = _resolve_asset_to_data_uri(attrs["src"], app_path, workspace_root)
            if data_uri is not None:
                attrs["src"] = data_uri
        if tag == "video" and isinstance(attrs.get("poster"), str):
            data_uri = _resolve_asset_to_data_uri(attrs["poster"], app_path, workspace_root)
            if data_uri is not None:
                attrs["poster"] = data_uri
        if isinstance(attrs.get("srcset"), str):
            attrs["srcset"] = _inline_srcset_assets(attrs["srcset"], app_path, workspace_root)
        if isinstance(attrs.get("style"), str):
            attrs["style"] = _inline_css_assets(attrs["style"], app_path, workspace_root)
    if tag == "style" and isinstance(node.get("text"), str):
        node["text"] = _inline_css_assets(node["text"], app_path, workspace_root)
    if tag in {"md", "markdown"} and isinstance(node.get("text"), str):
        node["text"] = _inline_markdown_assets(node["text"], app_path, workspace_root)
    for child in node.get("children") or []:
        if isinstance(child, dict):
            _inline_assets_in_node(child, app_path, workspace_root)


def _validate_and_build_shell(
    loaded: LoadedApp,
    *,
    datasets: dict[str, Any],
    artifacts: dict[str, Any],
    workspace_root: Path | None = None,
) -> dict[str, Any]:
    """Validate Plotly figures, inline local assets into the AST, and build the static shell dict."""
    for card_id, art in (artifacts or {}).items():
        if isinstance(art, dict) and (art.get("kind") == "plotly" or "output" in art or "figure" in art):
            fig_payload = art.get("output") if "output" in art else art.get("figure")
            if fig_payload is not None:
                ok_fig, fig_err = validate_plotly_figure(fig_payload)
                if not ok_fig:
                    raise ValueError(f"Malformed chart artifact '{card_id}': {fig_err}")
    for qname, ds in (datasets or {}).items():
        if isinstance(ds, dict) and ds.get("figure") is not None:
            ok_fig, fig_err = validate_plotly_figure(ds["figure"])
            if not ok_fig:
                raise ValueError(f"Malformed Plotly figure in dataset '{qname}': {fig_err}")
    doc_dict = loaded.document.model_dump(mode="json")
    body = doc_dict.get("body")
    if isinstance(body, dict):
        _inline_assets_in_node(body, loaded.entry.path, workspace_root=workspace_root)
    return {
        "id": loaded.entry.app_id,
        "title": loaded.entry.title,
        "rel_path": loaded.entry.rel_path,
        "has_lock": loaded.lock is not None,
        "document": doc_dict,
        "parse_errors": [e.model_dump(mode="json") for e in loaded.parse_errors],
    }


def build_static_bundle(
    loaded: LoadedApp,
    *,
    datasets: dict[str, Any],
    artifacts: dict[str, Any],
    param_values: dict[str, Any] | None = None,
    exported_at: str | None = None,
    workspace_root: Path | None = None,
    compiled_sql: str | None = None,
    registry: ConnectionsRegistry | None = None,
) -> dict[str, Any]:
    """Assemble the single-app `window.__DOT_APP_STATIC_BUNDLE__` payload."""
    shell = _validate_and_build_shell(
        loaded,
        datasets=datasets,
        artifacts=artifacts,
        workspace_root=workspace_root,
    )
    canonical_params = _canonicalize_export_param_values(loaded.document, param_values)
    resolved_sql = (
        compiled_sql if compiled_sql is not None else format_compiled_sql(loaded, datasets=datasets, registry=registry)
    )
    return {
        "version": __version__,
        "exportedAt": exported_at or datetime.now(UTC).isoformat(),
        "appId": loaded.entry.app_id,
        "title": loaded.entry.title,
        "shell": shell,
        "datasets": datasets,
        "artifacts": artifacts,
        "paramValues": canonical_params,
        "source": loaded.source,
        "compiled_sql": resolved_sql,
    }


def build_workspace_static_bundle(
    *,
    apps: list[dict[str, Any]],
    apps_data: dict[str, dict[str, Any]],
    title: str = "Dot Apps",
    exported_at: str | None = None,
) -> dict[str, Any]:
    """Assemble the multi-app gallery `window.__DOT_APP_STATIC_BUNDLE__` (version 2) payload."""
    ts = exported_at or datetime.now(UTC).isoformat()
    return {
        "version": 2,
        "mode": "gallery",
        "config": {
            "title": title,
            "dev": False,
            "static": True,
            "exported_at": ts,
        },
        "apps": apps,
        "apps_data": apps_data,
    }


def _render_static_bundle_html(
    bundle: dict[str, Any],
    *,
    page_title: str,
    standalone_dir: Path | None = None,
) -> str:
    """Wrap a static bundle payload into a single self-contained HTML file with viewer assets."""
    safe_bundle_json = serialize_safe_inline_json(bundle)
    safe_title = html.escape(page_title or "Dot App", quote=True)

    assets_dir = (standalone_dir or STATIC_STANDALONE_DIR).resolve()
    js_path = assets_dir / "static-viewer.js"
    css_path = assets_dir / "static-viewer.css"

    if js_path.is_file():
        viewer_js = _CLOSE_SCRIPT_RE.sub(r"<\\/script", js_path.read_text(encoding="utf-8"))
        viewer_css = (
            _CLOSE_STYLE_RE.sub(r"<\\/style", css_path.read_text(encoding="utf-8")) if css_path.is_file() else ""
        )
        # Include scoped app utilities (e.g. max-w-6xl, space-y-4) when not already bundled in static-viewer.css
        app_utils_path = assets_dir.parent / "app-utilities.css"
        if app_utils_path.is_file() and ".dot-app-scope .max-w-6xl" not in viewer_css:
            app_utils_css = _CLOSE_STYLE_RE.sub(r"<\\/style", app_utils_path.read_text(encoding="utf-8"))
            viewer_css = f"{viewer_css}\n{app_utils_css}" if viewer_css else app_utils_css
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


def build_static_html(
    loaded: LoadedApp,
    *,
    datasets: dict[str, Any],
    artifacts: dict[str, Any],
    param_values: dict[str, Any] | None = None,
    standalone_dir: Path | None = None,
    exported_at: str | None = None,
    workspace_root: Path | None = None,
    compiled_sql: str | None = None,
    registry: ConnectionsRegistry | None = None,
) -> str:
    """Render a single self-contained HTML report with embedded bundle + standalone viewer."""
    bundle = build_static_bundle(
        loaded,
        datasets=datasets,
        artifacts=artifacts,
        param_values=param_values,
        exported_at=exported_at,
        workspace_root=workspace_root,
        compiled_sql=compiled_sql,
        registry=registry,
    )
    return _render_static_bundle_html(
        bundle,
        page_title=loaded.entry.title or loaded.entry.app_id or "Dot App",
        standalone_dir=standalone_dir,
    )


def build_workspace_static_html(
    *,
    apps: list[dict[str, Any]],
    apps_data: dict[str, dict[str, Any]],
    title: str = "Dot Apps",
    standalone_dir: Path | None = None,
    exported_at: str | None = None,
) -> str:
    """Render a self-contained multi-app static gallery HTML page."""
    bundle = build_workspace_static_bundle(
        apps=apps,
        apps_data=apps_data,
        title=title,
        exported_at=exported_at,
    )
    return _render_static_bundle_html(
        bundle,
        page_title=title,
        standalone_dir=standalone_dir,
    )


def export_app(
    app_file: Path,
    output: Path,
    *,
    connections_path: Path | None = None,
    param_values: dict[str, Any] | None = None,
    allow_partial: bool = False,
    standalone_dir: Path | None = None,
    exported_at: str | None = None,
    engine: AppRuntimeEngine | None = None,
) -> tuple[Path, dict[str, Any]]:
    """Execute a single `.app` file and write a self-contained static HTML snapshot."""
    resolved_app = app_file.resolve()
    if not resolved_app.is_file() or resolved_app.suffix != ".app":
        raise FileNotFoundError(f"App file not found or not a .app file: {app_file}")

    def _run_with_engine(eng: AppRuntimeEngine) -> tuple[Path, dict[str, Any]]:
        app_id = resolved_app.stem
        loaded = eng.load_app(app_id)
        if loaded.parse_errors and not allow_partial:
            msgs = "; ".join(e.message for e in loaded.parse_errors)
            raise ValueError(f"Parse error(s) in '{resolved_app.name}': {msgs}")
        _valid_arts, invalid_arts = _load_sibling_chart_artifacts_detailed(
            loaded.entry.path,
            workspace_root=eng.workspace_root,
        )
        if invalid_arts and not allow_partial:
            details = "; ".join(f"{fp.name}: {reason}" for fp, reason in invalid_arts)
            raise ValueError(f"Malformed chart artifact(s) in '{resolved_app.name}': {details}")

        datasets: dict[str, Any] = {}
        artifacts: dict[str, Any] = {}
        for ev in eng.stream_app_runtime(app_id, param_values=param_values or {}, refresh=True, loaded=loaded):
            if ev["type"] == "dataset":
                datasets[ev["query_name"]] = ev["dataset"]
            elif ev["type"] == "artifact":
                artifacts[ev["card_id"]] = ev["artifact"]

        failed = [name for name, ds in datasets.items() if ds.get("status") == "failed"]
        if failed and not allow_partial:
            details = "; ".join(f"{n}: {datasets[n].get('error') or 'Query failed'}" for n in failed)
            raise ValueError(f"Query failure(s) in '{app_id}': {details}")

        bundle = build_static_bundle(
            loaded,
            datasets=datasets,
            artifacts=artifacts,
            param_values=param_values,
            exported_at=exported_at,
            workspace_root=eng.workspace_root,
            registry=eng._get_registry(),
        )
        html_doc = _render_static_bundle_html(
            bundle,
            page_title=loaded.entry.title or loaded.entry.app_id or "Dot App",
            standalone_dir=standalone_dir,
        )
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(html_doc, encoding="utf-8")
        return output, bundle

    if engine is not None:
        return _run_with_engine(engine)

    with tempfile.TemporaryDirectory(prefix="dot-apps-export-") as tmp_cache:
        eng = AppRuntimeEngine(
            resolved_app,
            connections_path=connections_path,
            cache_dir=Path(tmp_cache),
            dev_mode=False,
        )
        try:
            return _run_with_engine(eng)
        finally:
            with contextlib.suppress(Exception):
                eng.malloy_engine.stop()
            with contextlib.suppress(Exception):
                shutdown_python_pool()
            with contextlib.suppress(Exception):
                close_sql_pools()


def export_workspace(
    workspace_dir: Path,
    output_dir: Path,
    *,
    connections_path: Path | None = None,
    title: str | None = None,
    allow_partial: bool = False,
    nojekyll: bool = True,
    standalone_dir: Path | None = None,
    exported_at: str | None = None,
    engine: AppRuntimeEngine | None = None,
) -> tuple[Path, dict[str, Any]]:
    """Execute every `.app` in `workspace_dir` and write a self-contained static gallery site."""
    resolved_dir = workspace_dir.resolve()
    if not resolved_dir.is_dir():
        raise FileNotFoundError(f"Workspace directory not found: {workspace_dir}")

    gallery_title = (title or "").strip() or "Dot Apps"

    def _run_with_engine(eng: AppRuntimeEngine) -> tuple[Path, dict[str, Any]]:
        entries = eng.list_apps()
        if not entries:
            raise ValueError(f"No .app files found in {resolved_dir}")

        apps_meta: list[dict[str, Any]] = []
        apps_data: dict[str, dict[str, Any]] = {}
        registry = eng._get_registry()

        for entry in entries:
            loaded = eng.load_app(entry.app_id)
            if loaded.parse_errors and not allow_partial:
                msgs = "; ".join(e.message for e in loaded.parse_errors)
                raise ValueError(f"Parse error(s) in '{entry.rel_path}': {msgs}")

            _valid_arts, invalid_arts = _load_sibling_chart_artifacts_detailed(
                loaded.entry.path,
                workspace_root=eng.workspace_root,
            )
            if invalid_arts and not allow_partial:
                details = "; ".join(f"{fp.name}: {reason}" for fp, reason in invalid_arts)
                raise ValueError(f"Malformed chart artifact(s) in '{entry.rel_path}': {details}")

            datasets: dict[str, Any] = {}
            artifacts: dict[str, Any] = {}
            for ev in eng.stream_app_runtime(entry.app_id, param_values={}, refresh=True, loaded=loaded):
                if ev["type"] == "dataset":
                    datasets[ev["query_name"]] = ev["dataset"]
                elif ev["type"] == "artifact":
                    artifacts[ev["card_id"]] = ev["artifact"]

            failed = [name for name, ds in datasets.items() if ds.get("status") == "failed"]
            if failed and not allow_partial:
                details = "; ".join(f"{n}: {datasets[n].get('error') or 'Query failed'}" for n in failed)
                raise ValueError(f"Query failure(s) in '{entry.app_id}': {details}")

            shell = _validate_and_build_shell(
                loaded,
                datasets=datasets,
                artifacts=artifacts,
                workspace_root=eng.workspace_root,
            )
            compiled_sql = format_compiled_sql(loaded, datasets=datasets, registry=registry)
            apps_meta.append(serialize_app_entry(loaded.entry))
            apps_data[entry.app_id] = {
                "shell": shell,
                "datasets": datasets,
                "artifacts": artifacts,
                "source": loaded.source,
                "compiled_sql": compiled_sql,
            }

        bundle = build_workspace_static_bundle(
            apps=apps_meta,
            apps_data=apps_data,
            title=gallery_title,
            exported_at=exported_at,
        )
        html_doc = _render_static_bundle_html(
            bundle,
            page_title=gallery_title,
            standalone_dir=standalone_dir,
        )

        if output_dir.suffix.lower() in {".html", ".htm"}:
            index_path = output_dir
            index_path.parent.mkdir(parents=True, exist_ok=True)
            index_path.write_text(html_doc, encoding="utf-8")
        else:
            output_dir.mkdir(parents=True, exist_ok=True)
            index_path = output_dir / "index.html"
            index_path.write_text(html_doc, encoding="utf-8")
            if nojekyll:
                (output_dir / ".nojekyll").write_text("", encoding="utf-8")
        return index_path, bundle

    if engine is not None:
        return _run_with_engine(engine)

    with tempfile.TemporaryDirectory(prefix="dot-apps-export-") as tmp_cache:
        eng = AppRuntimeEngine(
            resolved_dir,
            connections_path=connections_path,
            cache_dir=Path(tmp_cache),
            dev_mode=False,
        )
        try:
            return _run_with_engine(eng)
        finally:
            with contextlib.suppress(Exception):
                eng.malloy_engine.stop()
            with contextlib.suppress(Exception):
                shutdown_python_pool()
            with contextlib.suppress(Exception):
                close_sql_pools()
