"""Standalone FastAPI server for `dot-apps` (runtime API, SSE streaming, hot reload, static SPA)."""

from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import threading
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from loguru import logger
from pydantic import BaseModel, Field
from python_multipart.exceptions import MultipartParseError
from python_multipart.multipart import MultipartParser, parse_options_header
from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

from dot_apps import __version__
from dot_apps.auth import AuthConfig, install_oidc_routes, resolve_viewer, viewer_owner_key
from dot_apps.connectors import close_sql_pools
from dot_apps.lock import lock_path_for
from dot_apps.parser.app_viewer_scope import ViewerScopeError
from dot_apps.parser.json_utils import to_jsonable
from dot_apps.python_runner import shutdown_python_pool
from dot_apps.runtime import (
    DEFAULTS_FILENAME,
    AppRuntimeEngine,
    format_compiled_sql,
    serialize_app_entry,
)
from dot_apps.runtime import uploads as _uploads_mod
from dot_apps.runtime.engine import resolve_confined_asset_root
from dot_apps.runtime.uploads import MAX_UPLOAD_BYTES
from dot_apps.state import AppStateStore

STATIC_DIR = Path(__file__).resolve().parent / "static"
_MULTIPART_OVERHEAD_BYTES = 64 * 1024  # Max allowed framing/header overhead around an uploaded file


class _UploadTooLargeError(Exception):
    """Internal signal to abort multipart streaming immediately when ingress cap is exceeded."""


def _is_allowed_dev_ws_origin(ws: WebSocket) -> bool:
    """Allow only same-origin or loopback Origins on the dev reload WebSocket (checked before accept)."""
    origin = ws.headers.get("origin")
    if origin is None:
        return True
    cleaned = origin.strip()
    if not cleaned or cleaned.lower() == "null":
        return False
    parsed = urlsplit(cleaned)
    if parsed.scheme.lower() not in {"http", "https"} or not parsed.hostname:
        return False
    req_host = (ws.headers.get("host") or ws.url.netloc or "").strip().lower()
    if req_host and parsed.netloc.lower() == req_host:
        return True
    return parsed.hostname.lower() in {"localhost", "127.0.0.1", "::1"}


def _decode_disposition_filename(params: dict[bytes, bytes]) -> str:
    raw_star = params.get(b"filename*")
    if raw_star:
        text = raw_star.decode("utf-8", errors="replace")
        if "''" in text:
            _, _, encoded = text.partition("''")
            return unquote(encoded)
        return unquote(text)
    raw_plain = params.get(b"filename")
    if raw_plain:
        return raw_plain.decode("utf-8", errors="replace")
    return "upload.csv"


async def _read_bounded_multipart_file(request: Request, max_bytes: int) -> tuple[str, str, bytes]:
    """Stream a single `file` field from `multipart/form-data` enforcing `max_bytes` without temp-file spooling."""
    ct_header = (request.headers.get("content-type") or "").encode("latin-1", errors="ignore")
    content_type, ct_params = parse_options_header(ct_header)
    if content_type.lower() != b"multipart/form-data" or b"boundary" not in ct_params:
        raise HTTPException(status_code=400, detail="Expected multipart/form-data upload with boundary.")

    raw_cap = max_bytes + _MULTIPART_OVERHEAD_BYTES
    cl_header = request.headers.get("content-length")
    if cl_header is not None:
        try:
            content_length = int(cl_header.strip())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid Content-Length header.") from exc
        if content_length < 0:
            raise HTTPException(status_code=400, detail="Invalid Content-Length header.")
        if content_length > raw_cap:
            raise HTTPException(
                status_code=413,
                detail=f"Uploaded file exceeds {max_bytes} byte limit.",
            )

    state: dict[str, Any] = {
        "cur_header_name": bytearray(),
        "cur_header_val": bytearray(),
        "part_headers": {},
        "is_file_part": False,
        "found_file": False,
        "file_part_completed": False,
        "stream_completed": False,
        "filename": "upload.csv",
        "file_content_type": "",
        "file_bytes": 0,
        "chunks": [],
    }

    def on_part_begin() -> None:
        state["cur_header_name"] = bytearray()
        state["cur_header_val"] = bytearray()
        state["part_headers"] = {}
        state["is_file_part"] = False

    def on_header_field(data: bytes, start: int, end: int) -> None:
        state["cur_header_name"].extend(data[start:end])

    def on_header_value(data: bytes, start: int, end: int) -> None:
        state["cur_header_val"].extend(data[start:end])

    def on_header_end() -> None:
        name = bytes(state["cur_header_name"]).decode("latin-1").strip().lower()
        val = bytes(state["cur_header_val"]).strip()
        state["part_headers"][name] = val
        state["cur_header_name"] = bytearray()
        state["cur_header_val"] = bytearray()

    def on_headers_finished() -> None:
        disp = state["part_headers"].get("content-disposition", b"")
        _disp_type, disp_params = parse_options_header(disp)
        field_name = disp_params.get(b"name", b"").decode("utf-8", errors="replace")
        if field_name == "file" and not state["found_file"]:
            state["is_file_part"] = True
            state["found_file"] = True
            state["filename"] = _decode_disposition_filename(disp_params)
            state["file_content_type"] = (
                state["part_headers"].get("content-type", b"").decode("latin-1", errors="ignore").strip()
            )

    def on_part_data(data: bytes, start: int, end: int) -> None:
        if not state["is_file_part"]:
            return
        chunk_len = end - start
        if chunk_len <= 0:
            return
        state["file_bytes"] += chunk_len
        if state["file_bytes"] > max_bytes:
            raise _UploadTooLargeError()
        state["chunks"].append(bytes(data[start:end]))

    def on_part_end() -> None:
        if state["is_file_part"]:
            state["file_part_completed"] = True
        state["is_file_part"] = False

    def on_end() -> None:
        state["stream_completed"] = True

    parser = MultipartParser(
        ct_params[b"boundary"],
        {
            "on_part_begin": on_part_begin,
            "on_header_field": on_header_field,
            "on_header_value": on_header_value,
            "on_header_end": on_header_end,
            "on_headers_finished": on_headers_finished,
            "on_part_data": on_part_data,
            "on_part_end": on_part_end,
            "on_end": on_end,
        },
    )

    raw_bytes_read = 0
    try:
        async for chunk in request.stream():
            if not chunk:
                continue
            raw_bytes_read += len(chunk)
            if raw_bytes_read > raw_cap:
                raise _UploadTooLargeError()
            parser.write(chunk)
        parser.finalize()
    except _UploadTooLargeError as exc:
        raise HTTPException(
            status_code=413,
            detail=f"Uploaded file exceeds {max_bytes} byte limit.",
        ) from exc
    except MultipartParseError as exc:
        raise HTTPException(status_code=400, detail="Malformed multipart upload.") from exc

    if not state["stream_completed"]:
        raise HTTPException(status_code=400, detail="Incomplete multipart upload.")
    if not state["found_file"]:
        raise HTTPException(status_code=422, detail="Missing required 'file' field in multipart upload.")
    if not state["file_part_completed"]:
        raise HTTPException(status_code=400, detail="Incomplete multipart upload.")
    return state["filename"], state["file_content_type"], b"".join(state["chunks"])


_PRECOMPRESSED_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp", ".gif", ".woff2", ".gz", ".br", ".zip"})


class _NonSSEGZipMiddleware:
    """Apply GZip compression to responses >= 1 KiB while bypassing SSE streams and precompressed binaries."""

    def __init__(self, app: ASGIApp, minimum_size: int = 1024) -> None:
        self._app = app
        self._gzip = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            raw_path = str(scope.get("path", "")).rstrip("/")
            ext = Path(raw_path).suffix.lower()
            if not raw_path.endswith("/runtime/stream") and ext not in _PRECOMPRESSED_EXTS:
                await self._gzip(scope, receive, send)
                return
        await self._app(scope, receive, send)


class _ImmutableStaticFiles(StaticFiles):
    """StaticFiles with long-lived immutable caching for content-hashed Vite `/assets/*`."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        resp = await super().get_response(path, scope)
        if resp.status_code == 200:
            resp.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        return resp


class RuntimeRequest(BaseModel):
    params: dict[str, Any] = Field(default_factory=dict)
    refresh: bool = False
    force_refresh: bool = False

    @property
    def should_refresh(self) -> bool:
        return bool(self.refresh or self.force_refresh)


class NamedQueryRequest(BaseModel):
    params: dict[str, Any] = Field(default_factory=dict)
    overrides: dict[str, Any] = Field(default_factory=dict)
    refresh: bool = False


class StateUpdateRequest(BaseModel):
    key: str
    value: Any = None
    delete: bool = False


class _ReloadHub:
    """Tracks dev WebSocket clients and broadcasts file change events."""

    def __init__(self) -> None:
        self._clients: set[WebSocket] = set()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._clients.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self._clients.discard(ws)

    async def broadcast(self, payload: dict[str, Any]) -> None:
        dead: list[WebSocket] = []
        for ws in list(self._clients):
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._clients.discard(ws)


def create_app(
    engine: AppRuntimeEngine,
    *,
    auth_config: AuthConfig | None = None,
    dot_url: str | None = None,
    static_dir: Path | None = None,
) -> FastAPI:
    auth = auth_config or AuthConfig.from_env()
    dot_handoff_url = (dot_url or os.environ.get("DOT_URL") or "").strip().rstrip("/")
    spa_dir = (static_dir or STATIC_DIR).resolve()
    state_store = AppStateStore(engine.cache_dir / "state.sqlite")
    reload_hub = _ReloadHub()

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncGenerator[None]:
        watch_task: asyncio.Task[None] | None = None
        if engine.dev_mode:
            watch_task = asyncio.create_task(_watch_workspace(engine, reload_hub))
        try:
            yield
        finally:
            if watch_task is not None:
                watch_task.cancel()
                with suppress(asyncio.CancelledError):
                    await watch_task
            with suppress(Exception):
                engine.malloy_engine.stop()
            with suppress(Exception):
                shutdown_python_pool()
            with suppress(Exception):
                close_sql_pools()

    app = FastAPI(title="Dot Apps", version=__version__, lifespan=lifespan)
    cors_env = (os.environ.get("DOT_APPS_CORS_ORIGINS") or "").strip()
    if cors_env:
        cors_origins = [o.strip() for o in cors_env.split(",") if o.strip()]
    else:
        cors_origins = ["*"] if auth.mode == "none" else []
    if cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=cors_origins,
            allow_credentials=False,
            allow_methods=["*"],
            allow_headers=["*"],
        )
    app.add_middleware(_NonSSEGZipMiddleware, minimum_size=1024)
    install_oidc_routes(app, auth, dev_mode=engine.dev_mode)

    def _viewer(request: Request) -> dict[str, Any] | None:
        return resolve_viewer(request, auth)

    def _viewer_key(viewer: dict[str, Any] | None) -> str:
        return viewer_owner_key(viewer)

    @app.get("/healthz")
    async def healthz() -> dict[str, Any]:
        return {"ok": True, "version": __version__, "dev": engine.dev_mode}

    @app.post("/api/cache/clear")
    async def api_clear_cache(request: Request) -> dict[str, Any]:
        _viewer(request)
        engine.clear_parse_cache()
        engine.memo.clear()
        return {"ok": True}

    @app.post("/api/apps/{app_id:path}/cache/clear")
    async def api_clear_app_cache(app_id: str, request: Request) -> dict[str, Any]:
        viewer = _viewer(request)
        try:
            await asyncio.to_thread(engine.load_app, app_id, viewer=viewer)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        engine.clear_app_cache(app_id)
        return {"ok": True, "id": app_id}

    @app.get("/api/config")
    async def api_config(request: Request) -> dict[str, Any]:
        viewer: dict[str, Any] | None = None
        try:
            viewer = _viewer(request)
        except HTTPException:
            viewer = None
        return {
            "version": __version__,
            "dev": engine.dev_mode,
            "auth_mode": auth.mode,
            "dot_url": dot_handoff_url or None,
            "python_sandbox": engine.python_sandbox,
            "viewer": {"email": viewer.get("email"), "groups": viewer.get("groups", [])} if viewer else None,
        }

    @app.get("/api/apps")
    async def api_list_apps(request: Request) -> dict[str, Any]:
        _viewer(request)
        entries = await asyncio.to_thread(engine.list_apps)
        return {"apps": [serialize_app_entry(e) for e in entries]}

    @app.get("/api/apps/{app_id:path}/shell")
    async def api_app_shell(app_id: str, request: Request) -> dict[str, Any]:
        viewer = _viewer(request)
        try:
            loaded = await asyncio.to_thread(engine.load_app, app_id, viewer=viewer)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

        payload: dict[str, Any] = {
            "id": loaded.entry.app_id,
            "title": loaded.entry.title,
            "rel_path": loaded.entry.rel_path,
            "has_lock": loaded.lock is not None,
            "document": loaded.document.model_dump(mode="json"),
            "parse_errors": [e.model_dump(mode="json") for e in loaded.parse_errors],
        }
        if engine.dev_mode:
            payload["source_lines"] = loaded.source.splitlines()
        return payload

    @app.get("/api/apps/{app_id:path}/source")
    async def api_app_source(app_id: str, request: Request) -> dict[str, Any]:
        viewer = _viewer(request)
        try:
            loaded = await asyncio.to_thread(engine.load_app, app_id, viewer=viewer)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

        lock_path = lock_path_for(loaded.entry.path)
        lock_filename = lock_path.name if lock_path.is_file() else None
        compiled_sql = await asyncio.to_thread(
            format_compiled_sql,
            loaded,
            registry=engine._get_registry(),
        )
        return {
            "app_id": loaded.entry.app_id,
            "filename": loaded.entry.path.name,
            "source": loaded.source,
            "lock_filename": lock_filename,
            "compiled_sql": compiled_sql,
        }

    @app.post("/api/apps/{app_id:path}/runtime/stream")
    async def api_app_runtime_stream(app_id: str, body: RuntimeRequest, request: Request) -> StreamingResponse:
        viewer = _viewer(request)
        # Validate existence/RLS before starting stream so HTTP status is accurate
        try:
            loaded = await asyncio.to_thread(engine.load_app, app_id, viewer=viewer)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

        async def _event_gen() -> AsyncIterator[str]:
            queue: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue()
            loop = asyncio.get_running_loop()
            cancel_event = threading.Event()

            def _enqueue(item: dict[str, Any] | None) -> None:
                if not loop.is_closed():
                    with suppress(RuntimeError):
                        loop.call_soon_threadsafe(queue.put_nowait, item)

            def _produce() -> None:
                try:
                    for ev in engine.stream_app_runtime(
                        app_id,
                        param_values=body.params,
                        viewer=viewer,
                        refresh=body.should_refresh,
                        loaded=loaded,
                        cancel_event=cancel_event,
                    ):
                        if cancel_event.is_set():
                            break
                        _enqueue(ev)
                except Exception as exc:
                    if not cancel_event.is_set():
                        safe_err = engine._get_registry().redact_secrets(str(exc))
                        _enqueue({"type": "error", "error": safe_err})
                finally:
                    _enqueue(None)

            task = asyncio.create_task(asyncio.to_thread(_produce))
            try:
                while True:
                    ev = await queue.get()
                    if ev is None:
                        break
                    yield f"data: {json.dumps(to_jsonable(ev, default=str), allow_nan=False)}\n\n"
            finally:
                cancel_event.set()
                await task

        return StreamingResponse(
            _event_gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.post("/api/apps/{app_id:path}/runtime")
    async def api_app_runtime(app_id: str, body: RuntimeRequest, request: Request) -> dict[str, Any]:
        viewer = _viewer(request)
        try:
            loaded = await asyncio.to_thread(engine.load_app, app_id, viewer=viewer)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc

        datasets: dict[str, Any] = {}
        artifacts: dict[str, Any] = {}
        computed_at: str | None = None
        for ev in await asyncio.to_thread(
            lambda: list(
                engine.stream_app_runtime(
                    app_id,
                    param_values=body.params,
                    viewer=viewer,
                    refresh=body.should_refresh,
                    loaded=loaded,
                )
            )
        ):
            if ev["type"] == "dataset":
                datasets[ev["query_name"]] = ev["dataset"]
            elif ev["type"] == "artifact":
                artifacts[ev["card_id"]] = ev["artifact"]
            elif ev["type"] == "done":
                computed_at = ev.get("data_computed_at")
        return {
            "id": app_id,
            "datasets": datasets,
            "artifacts": artifacts,
            "data_computed_at": computed_at,
        }

    @app.post("/api/apps/{app_id:path}/queries/{query_name}")
    async def api_named_query(
        app_id: str,
        query_name: str,
        body: NamedQueryRequest,
        request: Request,
    ) -> dict[str, Any]:
        viewer = _viewer(request)
        merged = {**(body.params or {}), **(body.overrides or {})}
        try:
            ds, arts = await asyncio.to_thread(
                engine.execute_named_query,
                app_id,
                query_name,
                param_values=merged,
                viewer=viewer,
                refresh=body.refresh,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        ds_payload = ds.model_dump(mode="json")
        if ds.served_from is not None:
            ds_payload["served_from"] = ds.served_from
        return {
            "dataset": ds_payload,
            "artifacts": {a.card_id: a.model_dump(mode="json") for a in arts},
        }

    @app.post("/api/apps/{app_id:path}/actions/{action_name}")
    async def api_action(
        app_id: str,
        action_name: str,
        body: NamedQueryRequest,
        request: Request,
    ) -> dict[str, Any]:
        viewer = _viewer(request)
        merged = {**(body.params or {}), **(body.overrides or {})}
        try:
            ds, arts = await asyncio.to_thread(
                engine.execute_named_query,
                app_id,
                action_name,
                param_values=merged,
                viewer=viewer,
                refresh=True,
            )
        except (FileNotFoundError, KeyError) as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        if ds.status == "failed":
            raise HTTPException(status_code=400, detail=ds.error or "Action failed")
        ds_payload = ds.model_dump(mode="json")
        if ds.served_from is not None:
            ds_payload["served_from"] = ds.served_from
        return {
            "ok": True,
            "message": ds.message or f"Action '{action_name}' completed.",
            "dataset": ds_payload,
            "artifacts": {a.card_id: a.model_dump(mode="json") for a in arts},
        }

    @app.post("/api/apps/{app_id:path}/uploads")
    async def api_upload_file(app_id: str, request: Request) -> dict[str, Any]:
        # Authenticate & authorize BEFORE touching or parsing the request body
        viewer = _viewer(request)
        try:
            await asyncio.to_thread(engine.load_app, app_id, viewer=viewer)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        max_bytes = min(MAX_UPLOAD_BYTES, _uploads_mod.MAX_UPLOAD_BYTES)
        filename, content_type, content = await _read_bounded_multipart_file(request, max_bytes)
        try:
            rec = await asyncio.to_thread(
                engine.uploads.save,
                filename,
                content,
                owner_key=_viewer_key(viewer),
                content_type=content_type,
            )
        except ValueError as exc:
            raise HTTPException(status_code=413, detail=str(exc)) from exc
        return rec.to_public_dict()

    @app.get("/api/apps/{app_id:path}/state")
    async def api_get_state(app_id: str, request: Request) -> dict[str, Any]:
        viewer = _viewer(request)
        try:
            await asyncio.to_thread(engine.load_app, app_id, viewer=viewer)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        state = await asyncio.to_thread(state_store.get, app_id, _viewer_key(viewer))
        return {"state": state}

    @app.post("/api/apps/{app_id:path}/state")
    async def api_set_state(app_id: str, body: StateUpdateRequest, request: Request) -> dict[str, Any]:
        viewer = _viewer(request)
        try:
            await asyncio.to_thread(engine.load_app, app_id, viewer=viewer)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        try:
            state = await asyncio.to_thread(
                state_store.update,
                app_id,
                _viewer_key(viewer),
                key=body.key,
                value=body.value,
                delete=body.delete,
            )
        except ValueError as exc:
            raise HTTPException(status_code=413, detail=str(exc)) from exc
        return {"state": state}

    @app.get("/api/apps/{app_id:path}/assets/{asset_path:path}")
    async def api_app_asset(app_id: str, asset_path: str, request: Request) -> FileResponse:
        viewer = _viewer(request)
        entries = {e.app_id: e for e in await asyncio.to_thread(engine.list_apps)}
        resolved_app_id = app_id
        resolved_asset_path = asset_path
        entry = entries.get(resolved_app_id)
        if entry is None:
            # `{app_id:path}` is greedy, so `/assets/` inside `asset_path` splits at the last `/assets/`.
            combined = f"{app_id}/assets/{asset_path}"
            for candidate_id in sorted(entries, key=len, reverse=True):
                prefix = f"{candidate_id}/assets/"
                if combined.startswith(prefix):
                    resolved_app_id = candidate_id
                    resolved_asset_path = combined[len(prefix) :]
                    entry = entries[candidate_id]
                    break
        if entry is None:
            raise HTTPException(status_code=404, detail="App not found")
        try:
            await asyncio.to_thread(engine.load_app, resolved_app_id, viewer=viewer)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ViewerScopeError as exc:
            raise HTTPException(status_code=403, detail=str(exc)) from exc
        raw_roots = [
            entry.path.parent / f"{entry.path.stem}.assets",
            entry.path.parent / "assets",
            engine.workspace_root / "assets",
        ]
        target: Path | None = None
        for raw_root in raw_roots:
            assets_root = resolve_confined_asset_root(raw_root, engine.workspace_root)
            if assets_root is None:
                continue
            try:
                cand = (assets_root / resolved_asset_path).resolve()
            except OSError:
                continue
            if cand.is_relative_to(assets_root) and cand.is_file():
                target = cand
                break
        if target is None:
            raise HTTPException(status_code=404, detail="Asset not found")
        media_type, _ = mimetypes.guess_type(str(target))
        return FileResponse(target, media_type=media_type or "application/octet-stream")

    if engine.dev_mode:

        @app.websocket("/ws/reload")
        async def ws_reload(ws: WebSocket) -> None:
            if not _is_allowed_dev_ws_origin(ws):
                await ws.close(code=1008)
                return
            await reload_hub.connect(ws)
            try:
                while True:
                    await ws.receive_text()
            except WebSocketDisconnect:
                pass
            finally:
                reload_hub.disconnect(ws)

    # Serve prebuilt static SPA if available
    if (spa_dir / "assets").is_dir():
        app.mount("/assets", _ImmutableStaticFiles(directory=str(spa_dir / "assets")), name="spa-assets")

    @app.get("/{full_path:path}", response_model=None)
    async def serve_spa(full_path: str) -> Response:
        if full_path.startswith("api/"):
            return JSONResponse({"detail": "Not found"}, status_code=404)
        direct = (spa_dir / full_path).resolve()
        if full_path and direct.is_relative_to(spa_dir) and direct.is_file():
            headers = {"Cache-Control": "public, max-age=86400"} if direct.name == "app-utilities.css" else None
            return FileResponse(direct, headers=headers)
        index_html = spa_dir / "index.html"
        if index_html.exists():
            return FileResponse(index_html, headers={"Cache-Control": "no-cache"})
        return HTMLResponse(
            "<h1>Dot Apps</h1><p>UI bundle not built yet. Run <code>bun run build</code> in <code>packages/components</code>.</p>",
            status_code=200,
        )

    return app


async def _watch_workspace(engine: AppRuntimeEngine, hub: _ReloadHub) -> None:
    try:
        from watchfiles import awatch
    except ImportError:
        logger.warning("watchfiles not installed; hot reload disabled")
        return

    exts = {
        ".app",
        ".lock",
        ".malloy",
        ".sql",
        ".py",
        ".yaml",
        ".yml",
        ".json",
        ".css",
        ".js",
        ".png",
        ".svg",
        ".jpg",
        ".csv",
        ".parquet",
        ".duckdb",
    }
    watch_paths = [engine.base_dir]
    if engine.connections_path is not None:
        conn_parent = engine.connections_path.resolve().parent
        if not conn_parent.is_relative_to(engine.base_dir):
            watch_paths.append(conn_parent)
    if engine.workspace_root != engine.base_dir and not engine.workspace_root.is_relative_to(engine.base_dir):
        cur = engine.base_dir.parent
        while cur.is_relative_to(engine.workspace_root):
            cand = cur / DEFAULTS_FILENAME
            if cand.is_file() and cand not in watch_paths:
                watch_paths.append(cand)
            if cur == engine.workspace_root or cur.parent == cur:
                break
            cur = cur.parent
    async for changes in awatch(*watch_paths):
        relevant = []
        for _change, raw_path in changes:
            p = Path(raw_path)
            if ".dot-apps-cache" in p.parts or "node_modules" in p.parts or ".git" in p.parts:
                continue
            if p.suffix.lower() in exts:
                relevant.append(p.name)
        if relevant:
            engine.clear_parse_cache()
            engine.memo.clear()
            if any(name.startswith("connections.") for name in relevant):
                engine.reload_connections()
            logger.info(f"Hot reload triggered by: {', '.join(sorted(set(relevant)))}")
            await hub.broadcast({"type": "reload", "files": sorted(set(relevant))})
