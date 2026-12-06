"""Pluggable authentication & viewer identity extraction for Row-Level Security (RLS).

Modes:
  - `none`: anonymous (or optional `DOT_APPS_DEV_USER_EMAIL` for local RLS testing).
  - `proxy`: trusts reverse-proxy identity headers (Cloudflare Access, GCP IAP,
    OAuth2-Proxy, Pomerium): `X-Forwarded-Email` (or `Cf-Access-Authenticated-User-Email`),
    `X-Forwarded-Groups`, and `X-Forwarded-Attr-<name>` -> `viewer.attributes`.
  - `oidc`: OIDC / OAuth2 authorization code flow via Authlib + signed session cookie.
"""

from __future__ import annotations

import hashlib
import importlib
import json
import os
from dataclasses import dataclass, field
from typing import Any, Literal
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

AuthMode = Literal["none", "proxy", "oidc"]
_UNSAFE_HTTP_METHODS = frozenset({"POST", "PUT", "DELETE", "PATCH"})


def viewer_owner_key(viewer: dict[str, Any] | None) -> str:
    """Stable per-viewer identity key for state, upload, and worker isolation.

    Prefers verified OIDC `(iss, sub)` when both are non-empty opaque strings (preserved
    verbatim per OIDC Core 1.0 §5.7 — no trimming or trailing-slash stripping) so distinct
    signed identities never collapse to the same owner, falling back to `email` (for
    proxy/dev modes) or attributes hash.
    """
    if not viewer:
        return "anonymous"
    raw_iss = viewer.get("iss")
    raw_sub = viewer.get("sub")
    if isinstance(raw_iss, str) and isinstance(raw_sub, str) and raw_iss != "" and raw_sub != "":
        return f"oidc:{json.dumps([raw_iss, raw_sub], ensure_ascii=False, separators=(',', ':'))}"
    email = str(viewer.get("email") or "").strip().lower()
    if email:
        return f"user:{email}"
    attrs = viewer.get("attributes") or {}
    groups = viewer.get("groups") or []
    if attrs or groups:
        payload = json.dumps({"groups": sorted(map(str, groups)), "attributes": attrs}, sort_keys=True, default=str)
        return f"attrs:{hashlib.sha256(payload.encode('utf-8')).hexdigest()[:16]}"
    return "anonymous"


def _has_stable_oidc_principal(user: Any) -> bool:
    """True iff an OIDC session viewer dict carries both a non-empty opaque `iss` and `sub`."""
    if not isinstance(user, dict):
        return False
    iss = user.get("iss")
    sub = user.get("sub")
    return isinstance(iss, str) and isinstance(sub, str) and iss != "" and sub != ""


def _canonical_origin(scheme: str, netloc: str) -> tuple[str, str]:
    s = (scheme or "").strip().lower()
    n = (netloc or "").strip().lower()
    if s == "http" and n.endswith(":80"):
        n = n[:-3]
    elif s == "https" and n.endswith(":443"):
        n = n[:-4]
    return s, n


def is_same_origin_request(request: Request) -> bool:
    """Verify `Origin` (preferred) or `Referer` matches this request's origin.

    Rejects missing headers, `Origin: null`, and cross-origin values so cookie-authenticated
    mutations and `/auth/logout` cannot be triggered via cross-site CSRF.
    """
    raw_host = (request.headers.get("host") or request.url.netloc or "").strip()
    if not raw_host:
        return False
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",", 1)[0].strip().lower()
    req_scheme = (request.url.scheme or "http").strip().lower()
    effective_scheme = forwarded_proto if forwarded_proto in {"http", "https"} else req_scheme
    expected = _canonical_origin(effective_scheme, raw_host)

    origin = request.headers.get("origin")
    if origin is not None:
        cleaned = origin.strip()
        if not cleaned or cleaned.lower() == "null":
            return False
        parsed = urlsplit(cleaned)
        if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
            return False
        return _canonical_origin(parsed.scheme, parsed.netloc) == expected

    referer = request.headers.get("referer")
    if referer is not None:
        cleaned_ref = referer.strip()
        if not cleaned_ref:
            return False
        parsed_ref = urlsplit(cleaned_ref)
        if parsed_ref.scheme.lower() not in {"http", "https"} or not parsed_ref.netloc:
            return False
        return _canonical_origin(parsed_ref.scheme, parsed_ref.netloc) == expected

    return False


class _CookieCSRFMiddleware:
    """Reject cross-origin or headerless state-changing requests authenticated via OIDC session cookies."""

    def __init__(self, app: ASGIApp, session_cookie: str = "session") -> None:
        self._app = app
        self._session_cookie = session_cookie

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            method = str(scope.get("method") or "GET").upper()
            if method in _UNSAFE_HTTP_METHODS:
                request = Request(scope, receive=receive)
                path = str(scope.get("path") or "").rstrip("/")
                has_session_cookie = bool(request.cookies.get(self._session_cookie))
                has_session_viewer = bool((scope.get("session") or {}).get("viewer"))
                if (path == "/auth/logout" or has_session_cookie or has_session_viewer) and not is_same_origin_request(
                    request
                ):
                    resp = JSONResponse(
                        {"detail": "CSRF check failed: same-origin Origin or Referer header required"},
                        status_code=403,
                    )
                    await resp(scope, receive, send)
                    return
        await self._app(scope, receive, send)


@dataclass
class AuthConfig:
    mode: AuthMode = "none"
    email_header: str = "X-Forwarded-Email"
    groups_header: str = "X-Forwarded-Groups"
    attr_prefix: str = "X-Forwarded-Attr-"
    require_auth: bool = False
    # OIDC settings
    oidc_issuer: str = ""
    oidc_client_id: str = ""
    oidc_client_secret: str = ""
    session_secret: str = ""
    # Local dev override for testing `${user_email}` and `${attr.*}` RLS locally
    dev_user_email: str = ""
    dev_user_attrs: dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_env(cls, mode: AuthMode | None = None) -> AuthConfig:
        raw_mode = (mode or os.environ.get("DOT_APPS_AUTH", "none")).strip().lower()
        resolved_mode: AuthMode
        if raw_mode == "proxy":
            resolved_mode = "proxy"
        elif raw_mode == "oidc":
            resolved_mode = "oidc"
        else:
            resolved_mode = "none"
        dev_attrs: dict[str, Any] = {}
        for k, v in os.environ.items():
            if k.startswith("DOT_APPS_DEV_ATTR_"):
                attr_name = k[len("DOT_APPS_DEV_ATTR_") :].lower()
                dev_attrs[attr_name] = [x.strip() for x in v.split(",")] if "," in v else v
        return cls(
            mode=resolved_mode,
            email_header=os.environ.get("DOT_APPS_AUTH_EMAIL_HEADER", "X-Forwarded-Email"),
            groups_header=os.environ.get("DOT_APPS_AUTH_GROUPS_HEADER", "X-Forwarded-Groups"),
            attr_prefix=os.environ.get("DOT_APPS_AUTH_ATTR_PREFIX", "X-Forwarded-Attr-"),
            require_auth=resolved_mode in {"proxy", "oidc"},
            oidc_issuer=os.environ.get("DOT_APPS_OIDC_ISSUER", ""),
            oidc_client_id=os.environ.get("DOT_APPS_OIDC_CLIENT_ID", ""),
            oidc_client_secret=os.environ.get("DOT_APPS_OIDC_CLIENT_SECRET", ""),
            session_secret=os.environ.get("DOT_APPS_SESSION_SECRET", ""),
            dev_user_email=os.environ.get("DOT_APPS_DEV_USER_EMAIL", ""),
            dev_user_attrs=dev_attrs,
        )


def resolve_viewer(request: Request, config: AuthConfig) -> dict[str, Any] | None:
    """Extract normalized `{email, groups, attributes[, iss, sub]}` viewer dict from request."""
    if config.mode == "none":
        if config.dev_user_email or config.dev_user_attrs:
            return {
                "email": config.dev_user_email,
                "groups": [],
                "attributes": dict(config.dev_user_attrs),
            }
        return None

    if config.mode == "proxy":
        if config.email_header == "X-Forwarded-Email":
            email = (
                request.headers.get(config.email_header)
                or request.headers.get("Cf-Access-Authenticated-User-Email")
                or request.headers.get("X-Goog-Authenticated-User-Email")
                or ""
            ).strip()
        else:
            email = (request.headers.get(config.email_header) or "").strip()
        if email.startswith("accounts.google.com:"):
            email = email.split(":", 1)[1]
        if not email and config.require_auth:
            raise HTTPException(status_code=401, detail="Authentication required (missing identity header)")

        raw_groups = request.headers.get(config.groups_header) or ""
        groups = [g.strip() for g in raw_groups.split(",") if g.strip()]

        attrs: dict[str, Any] = {}
        prefix_lower = config.attr_prefix.lower()
        for hdr_key, hdr_val in request.headers.items():
            if hdr_key.lower().startswith(prefix_lower):
                name = hdr_key[len(config.attr_prefix) :].strip().lower().replace("-", "_")
                if not name:
                    continue
                if "," in hdr_val:
                    items = [x.strip() for x in hdr_val.split(",") if x.strip()]
                    if items:
                        attrs[name] = items
                else:
                    cleaned = hdr_val.strip()
                    if cleaned:
                        attrs[name] = cleaned
        if groups and "groups" not in attrs:
            attrs["groups"] = groups
        return {"email": email, "groups": groups, "attributes": attrs}

    if config.mode == "oidc":
        session = request.scope.get("session") or {}
        user = session.get("viewer")
        if user is not None and not _has_stable_oidc_principal(user):
            if config.require_auth:
                raise HTTPException(status_code=401, detail="Authenticated OIDC session missing stable principal")
            return None
        if not user and config.require_auth:
            raise HTTPException(status_code=401, detail="Sign in required (/auth/login)")
        return user

    return None


def _import_optional(module_name: str) -> Any:
    """Dynamically import an optional-extra module without static import-not-found suppression."""
    return importlib.import_module(module_name)


def install_oidc_routes(app: FastAPI, config: AuthConfig, *, dev_mode: bool = False) -> None:
    """Attach optional OIDC login/callback/logout routes when `auth=oidc`."""
    if config.mode != "oidc":
        return
    try:
        starlette_client = _import_optional("authlib.integrations.starlette_client")
        oauth_cls = getattr(starlette_client, "OAuth", None)
        if oauth_cls is None:
            raise ImportError("authlib.integrations.starlette_client.OAuth is unavailable")
        from starlette.middleware.sessions import SessionMiddleware
    except ImportError as exc:
        raise RuntimeError("Install OIDC support: `pip install dot-apps[oidc]`") from exc

    if not config.session_secret:
        raise RuntimeError("DOT_APPS_SESSION_SECRET must be set when auth=oidc")

    insecure_env = os.environ.get("DOT_APPS_INSECURE_COOKIES", "").strip().lower()
    https_env = os.environ.get("DOT_APPS_HTTPS_ONLY", "").strip().lower()
    if insecure_env in {"1", "true", "yes"}:
        https_only = False
    elif https_env in {"1", "true", "yes"}:
        https_only = True
    elif https_env in {"0", "false", "no"}:
        https_only = False
    else:
        https_only = not dev_mode

    # LIFO middleware order: SessionMiddleware runs before _CookieCSRFMiddleware so session is decoded first
    app.add_middleware(_CookieCSRFMiddleware, session_cookie="session")
    app.add_middleware(SessionMiddleware, secret_key=config.session_secret, same_site="lax", https_only=https_only)
    oauth = oauth_cls()
    oauth.register(
        name="oidc",
        server_metadata_url=f"{config.oidc_issuer.rstrip('/')}/.well-known/openid-configuration",
        client_id=config.oidc_client_id,
        client_secret=config.oidc_client_secret,
        client_kwargs={"scope": "openid email profile"},
    )

    @app.get("/auth/login")
    async def auth_login(request: Request) -> Response:
        redirect_uri = str(request.url_for("auth_callback"))
        return await oauth.oidc.authorize_redirect(request, redirect_uri)

    @app.get("/auth/callback")
    async def auth_callback(request: Request) -> RedirectResponse:
        token = await oauth.oidc.authorize_access_token(request)
        userinfo = token.get("userinfo") or {}
        raw_sub = userinfo.get("sub") if "sub" in userinfo else token.get("sub")
        raw_iss = userinfo.get("iss") if "iss" in userinfo else token.get("iss")
        sub = raw_sub if isinstance(raw_sub, str) else ""
        iss = raw_iss if isinstance(raw_iss, str) else ""
        email = str(userinfo.get("email") or "").strip()
        groups = userinfo.get("groups") or []
        attrs = {k: v for k, v in userinfo.items() if k not in {"sub", "iss", "aud", "exp", "iat", "nonce"}}
        viewer_obj = {
            "iss": iss,
            "sub": sub,
            "email": email,
            "groups": list(groups) if isinstance(groups, list) else [],
            "attributes": attrs,
        }
        if not _has_stable_oidc_principal(viewer_obj):
            request.session.clear()
            raise HTTPException(
                status_code=401,
                detail="OIDC identity missing stable principal (both non-empty iss and sub required)",
            )
        request.session["viewer"] = viewer_obj
        return RedirectResponse(url="/")

    @app.post("/auth/logout")
    async def auth_logout(request: Request) -> RedirectResponse:
        if not is_same_origin_request(request):
            raise HTTPException(
                status_code=403, detail="CSRF check failed: same-origin Origin or Referer header required"
            )
        request.session.clear()
        return RedirectResponse(url="/", status_code=303)

    @app.api_route("/auth/logout", methods=["GET", "HEAD", "PUT", "DELETE", "PATCH"])
    async def auth_logout_method_not_allowed() -> JSONResponse:
        return JSONResponse(
            {"detail": "Method Not Allowed — use POST /auth/logout"},
            status_code=405,
            headers={"Allow": "POST"},
        )
