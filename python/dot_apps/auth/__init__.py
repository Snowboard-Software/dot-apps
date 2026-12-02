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
import json
import os
from dataclasses import dataclass, field
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request

AuthMode = Literal["none", "proxy", "oidc"]


def viewer_owner_key(viewer: dict[str, Any] | None) -> str:
    """Stable per-viewer identity key for state & upload isolation (never collides with 'anonymous')."""
    if not viewer:
        return "anonymous"
    email = str(viewer.get("email") or "").strip().lower()
    if email:
        return f"user:{email}"
    attrs = viewer.get("attributes") or {}
    groups = viewer.get("groups") or []
    if attrs or groups:
        payload = json.dumps({"groups": sorted(map(str, groups)), "attributes": attrs}, sort_keys=True, default=str)
        return f"attrs:{hashlib.sha256(payload.encode('utf-8')).hexdigest()[:16]}"
    return "anonymous"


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
    def from_env(cls, mode: AuthMode | None = None) -> "AuthConfig":
        resolved_mode: AuthMode = mode or os.environ.get("DOT_APPS_AUTH", "none").strip().lower()  # type: ignore[assignment]
        if resolved_mode not in {"none", "proxy", "oidc"}:
            resolved_mode = "none"
        dev_attrs: dict[str, Any] = {}
        for k, v in os.environ.items():
            if k.startswith("DOT_APPS_DEV_ATTR_"):
                attr_name = k[len("DOT_APPS_DEV_ATTR_"):].lower()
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
    """Extract normalized `{email, groups, attributes}` viewer dict from request."""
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
                name = hdr_key[len(config.attr_prefix):].strip().lower().replace("-", "_")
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
        if not user and config.require_auth:
            raise HTTPException(status_code=401, detail="Sign in required (/auth/login)")
        return user

    return None


def install_oidc_routes(app: FastAPI, config: AuthConfig) -> None:
    """Attach optional OIDC login/callback/logout routes when `auth=oidc`."""
    if config.mode != "oidc":
        return
    try:
        from authlib.integrations.starlette_client import OAuth
        from starlette.middleware.sessions import SessionMiddleware
        from starlette.responses import RedirectResponse
    except ImportError as exc:
        raise RuntimeError("Install OIDC support: `pip install dot-apps[oidc]`") from exc

    if not config.session_secret:
        raise RuntimeError("DOT_APPS_SESSION_SECRET must be set when auth=oidc")

    https_only = os.environ.get("DOT_APPS_HTTPS_ONLY", "").strip().lower() in {"1", "true", "yes"}
    app.add_middleware(SessionMiddleware, secret_key=config.session_secret, same_site="lax", https_only=https_only)
    oauth = OAuth()
    oauth.register(
        name="oidc",
        server_metadata_url=f"{config.oidc_issuer.rstrip('/')}/.well-known/openid-configuration",
        client_id=config.oidc_client_id,
        client_secret=config.oidc_client_secret,
        client_kwargs={"scope": "openid email profile"},
    )

    @app.get("/auth/login")
    async def auth_login(request: Request):
        redirect_uri = str(request.url_for("auth_callback"))
        return await oauth.oidc.authorize_redirect(request, redirect_uri)

    @app.get("/auth/callback")
    async def auth_callback(request: Request):
        token = await oauth.oidc.authorize_access_token(request)
        userinfo = token.get("userinfo") or {}
        email = str(userinfo.get("email") or "").strip()
        groups = userinfo.get("groups") or []
        attrs = {k: v for k, v in userinfo.items() if k not in {"sub", "iss", "aud", "exp", "iat", "nonce"}}
        request.session["viewer"] = {"email": email, "groups": list(groups) if isinstance(groups, list) else [], "attributes": attrs}
        return RedirectResponse(url="/")

    @app.get("/auth/logout")
    async def auth_logout(request: Request):
        request.session.clear()
        return RedirectResponse(url="/")
