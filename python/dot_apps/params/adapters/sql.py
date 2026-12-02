"""SQL adapter: param substitution for textual SQL templates.

Thin wrapper around `rewrite_params` that exposes the canonical adapter
signature `(template, params, values, connection) → concrete_query`.

Handles `$name` literal substitution (per dialect), `$[name]` identifier
substitution, and explicit rejection of `$json(name)` markers.
"""

from __future__ import annotations

from typing import Any

from dot_apps.params.model import CanonicalParam
from dot_apps.params.rewrite import rewrite_params


def insert_params(
    template: str,
    params: dict[str, CanonicalParam],
    values: dict[str, Any],
    connection: dict[str, Any] | None = None,
) -> str:
    """Substitute params into a SQL template.

    `connection` informs dialect (via `type` field). `values` is merged over
    `params[*].default` upstream; this adapter treats `values` as authoritative.

    Returns the rewritten SQL string. Bind values are discarded — SQL is
    produced with escaped literals embedded inline (see `rewrite.py` docstring).
    """
    connector_type = (connection or {}).get("type", "postgres")
    rewritten, _ = rewrite_params(template, values, params, connector_type)
    return rewritten


__all__ = ["insert_params"]
