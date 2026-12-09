"""Whose eyes an App renders through, and the filters that follow them.

Two things live here because they are the same question asked twice.

**Is a real viewer identity attached to this render?** Most App surfaces execute
as the person looking at the screen, so row-level security lands on the right
rows by itself. The public share/embed surface does not: it executes as the
stored App *owner*, whose grants are usually wider than the anonymous reader's.
``viewer_identity_absent`` marks such a render, and ``render_lacks_viewer_identity``
lets the row-level layer refuse to serve governed rows through it. The check sits
in ``sql_runner`` next to the governed-table list, so it cannot be walked around
by a new endpoint that forgets to ask.

**Which value does "me" mean right now?** A filter may declare
``default="${user_email}"`` or ``default="${attr.region}"`` — the same tokens the
row-level rules use, so an admin learns one grammar rather than two. The value is
resolved here, server-side, from the identity that is actually executing; it is
never read from the request. Resolution failure denies: a "my accounts" dashboard
that quietly falls back to *everyone's* accounts is the failure this prevents.

The resolved value is server-enforced by default: client-supplied filter values
cannot override a viewer-bound filter (or any filter marked ``locked="true"`` or
``filterable=False``) unless the author explicitly marks the filter
``editable="true"`` to request an editable default instead of enforced RLS.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Generator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from dot_apps.parser.app_models import DotDocument


class ViewerScopeError(PermissionError):
    """A viewer-bound default could not be resolved. Always fails closed."""


# `${user_email}` and `${attr.<name>}` only — the subset of the row-level rule
# grammar that denotes a per-user VALUE. `${groupname}`/`${all_groupnames}` are
# deliberately excluded: they are list-shaped SQL fragments for a WHERE clause,
# not something a filter chip can display or a viewer can select.
VIEWER_TOKEN_RE = re.compile(r"^\$\{(user_email|attr\.[a-z][a-z0-9_]{0,63})\}$")

# Types whose value is a string the viewer picks. A toggle, number, date or
# identifier has no sensible "me", and `json` would smuggle structure through a
# security-adjacent token.
SINGLE_VALUE_TYPES = frozenset({"text", "select"})
MULTI_VALUE_TYPES = frozenset({"multi_select", "searchable_multi_select"})
VIEWER_DEFAULT_TYPES = SINGLE_VALUE_TYPES | MULTI_VALUE_TYPES

_NO_VIEWER_IDENTITY: ContextVar[bool] = ContextVar("dot_app_render_lacks_viewer", default=False)


@contextmanager
def viewer_identity_absent(absent: bool = True) -> Generator[None]:
    """Mark the enclosed App execution as running under a substitute identity.

    Set by the public/embed runtime, whose queries run as the App owner rather
    than the reader. Propagates into the query DAG's worker threads, which
    inherit the context via ``copy_context()``.
    """
    token = _NO_VIEWER_IDENTITY.set(bool(absent))
    try:
        yield
    finally:
        _NO_VIEWER_IDENTITY.reset(token)


def render_lacks_viewer_identity() -> bool:
    """True while a substitute-identity App render is executing."""
    return _NO_VIEWER_IDENTITY.get()


def viewer_token(raw: Any) -> str | None:
    """The viewer token a filter default names, or None if it is a plain value."""
    if not isinstance(raw, str):
        return None
    match = VIEWER_TOKEN_RE.match(raw.strip())
    return match.group(1) if match else None


# A whole-string `${...}` whose name starts with "user" or "attr": almost
# certainly a viewer token with a typo in it. A default that merely *contains*
# `${` — "Cost ${unit}" — is a literal and none of our business.
_NEAR_MISS_RE = re.compile(r"^\$\{\s*(user|attr)[^}]*\}$", re.IGNORECASE)


def looks_like_viewer_token(raw: Any) -> bool:
    """True for a default that means to be a viewer token but isn't one."""
    if not isinstance(raw, str):
        return False
    text = raw.strip()
    return bool(_NEAR_MISS_RE.match(text)) and viewer_token(text) is None


def viewer_default_type_error(param_type: str, token: str) -> str | None:
    """Why this token cannot be a default for this filter type, or None."""
    if param_type not in VIEWER_DEFAULT_TYPES:
        return (
            f'"${{{token}}}" needs a filter the viewer can hold a value in — '
            f"type {', '.join(sorted(VIEWER_DEFAULT_TYPES))}, not '{param_type}'."
        )
    return None


def _param_field(param: Any, field: str) -> Any:
    if isinstance(param, Mapping):
        return param.get(field)
    return getattr(param, field, None)


def source_viewer_tokens(params: Mapping[str, Any] | None) -> dict[str, str]:
    """Filter key → viewer token, for every param whose default names one."""
    found: dict[str, str] = {}
    for key, param in (params or {}).items():
        token = viewer_token(_param_field(param, "default"))
        if token:
            found[key] = token
    return found


def _resolved_value(token: str, param_type: str, org_id: str, user: dict[str, Any] | None) -> Any:
    """The concrete value `token` has for `user`, or raise."""
    user = user or {}
    if token == "user_email":
        email = str(user.get("email") or "").strip()
        if not email:
            raise ViewerScopeError(
                "This dashboard filters to the person viewing it, and your session has no email address."
            )
        return [email] if param_type in MULTI_VALUE_TYPES else email

    name = token.split(".", 1)[1]
    attrs = user.get("attributes") or {}
    if name not in attrs or attrs[name] is None:
        raise ViewerScopeError(f"Viewer attribute '{name}' is not present for the current user.")

    raw = attrs[name]
    raw_values = list(raw) if isinstance(raw, (list, tuple, set)) else [raw]
    values = [v.strip() if isinstance(v, str) else v for v in raw_values if v is not None and str(v).strip() != ""]
    if not values:
        raise ViewerScopeError(f"Viewer attribute '{name}' has no values for the current user.")
    if param_type in MULTI_VALUE_TYPES:
        return values
    if len(values) > 1:
        raise ViewerScopeError(
            f"You have {len(values)} values for '{name}', so this single-choice filter cannot "
            "default to one of them. Make it a multi-select filter."
        )
    return values[0]


def is_enforced_param(param: Any) -> bool:
    """True if this param is server-enforced and must ignore client overrides."""
    if _param_field(param, "enforced"):
        return True
    filterable = _param_field(param, "filterable")
    return filterable is False


def resolve_viewer_defaults(
    params: Mapping[str, Any] | None,
    org_id: str,
    user: dict[str, Any] | None,
    *,
    value_resolver: Callable[[str, str, str, dict[str, Any] | None], Any] | None = None,
    enforce_by_default: bool = True,
) -> dict[str, Any]:
    """Return `params` with every viewer-token default replaced by its value.

    Returns a NEW mapping and never mutates the input: the document it comes
    from is cached per build and shared between viewers, so writing one
    person's email into it would hand that value to the next reader.

    Raises ``ViewerScopeError`` when a token cannot be resolved, including when
    the render carries no viewer identity at all — a substitute identity must
    never stand in for "me".
    """
    tokens = source_viewer_tokens(params)
    if not tokens:
        return dict(params or {})

    if render_lacks_viewer_identity():
        raise ViewerScopeError(
            "This dashboard filters to the person viewing it, so it can only be opened "
            "by a signed-in member of this workspace."
        )

    resolver = value_resolver or _resolved_value
    resolved: dict[str, Any] = dict(params or {})
    for key, token in tokens.items():
        param = resolved[key]
        param_type = str(_param_field(param, "type") or "text")
        type_error = viewer_default_type_error(param_type, token)
        if type_error:
            raise ViewerScopeError(type_error)
        value = resolver(token, param_type, org_id, user)
        if enforce_by_default:
            enforced = bool(_param_field(param, "enforced")) or not bool(_param_field(param, "editable"))
            if isinstance(param, Mapping):
                resolved[key] = {**param, "default": value, "enforced": enforced}
            else:
                updates: dict[str, Any] = {"default": value}
                if hasattr(param, "enforced"):
                    updates["enforced"] = enforced
                resolved[key] = param.model_copy(update=updates)
        else:
            if isinstance(param, Mapping):
                resolved[key] = {**param, "default": value}
            else:
                resolved[key] = param.model_copy(update={"default": value})
    return resolved


def params_without_viewer_defaults(params: Mapping[str, Any] | None) -> dict[str, Any]:
    """Return `params` with every viewer-token default cleared to None.

    For work that happens with nobody looking — compiling a build — a filter
    that means "me" has no value at all. Leaving the raw token in place makes it
    a literal nobody matches, so the build sees an empty table, derives a card
    with no columns from it, and warns the author that their filters exclude
    everything. Treating it as unset is both true and useful: the build sees the
    shape of the data, and the token still travels into the artifact for the
    runtime to resolve per viewer.

    Also clears ``enforced`` to ``False`` on those cleared viewer-token params so
    headless builds never trip ``ERR-RLS-SCOPE`` on the unset default.
    """
    tokens = source_viewer_tokens(params)
    resolved: dict[str, Any] = dict(params or {})
    for key in tokens:
        param = resolved[key]
        if isinstance(param, Mapping):
            resolved[key] = {**param, "default": None, "enforced": False}
        else:
            updates: dict[str, Any] = {"default": None}
            if hasattr(param, "enforced"):
                updates["enforced"] = False
            resolved[key] = param.model_copy(update=updates)
    return resolved


def document_with_viewer_defaults(
    document: DotDocument,
    org_id: str,
    user: dict[str, Any] | None,
    *,
    value_resolver: Callable[[str, str, str, dict[str, Any] | None], Any] | None = None,
    enforce_by_default: bool = True,
) -> DotDocument:
    """A copy of `document` whose filter defaults are resolved for `user`.

    The copy is what both the browser and the query layer see, so the filter
    chip reads "me" and the SQL binds the same value.
    """
    config = getattr(document, "config", None)
    params = getattr(config, "params", None) if config is not None else None
    if config is None or not source_viewer_tokens(params):
        return document
    resolved = resolve_viewer_defaults(
        params,
        org_id,
        user,
        value_resolver=value_resolver,
        enforce_by_default=enforce_by_default,
    )
    return document.model_copy(update={"config": config.model_copy(update={"params": resolved})})


__all__ = [
    "MULTI_VALUE_TYPES",
    "SINGLE_VALUE_TYPES",
    "VIEWER_DEFAULT_TYPES",
    "VIEWER_TOKEN_RE",
    "ViewerScopeError",
    "document_with_viewer_defaults",
    "is_enforced_param",
    "looks_like_viewer_token",
    "params_without_viewer_defaults",
    "render_lacks_viewer_identity",
    "resolve_viewer_defaults",
    "source_viewer_tokens",
    "viewer_default_type_error",
    "viewer_identity_absent",
    "viewer_token",
]
