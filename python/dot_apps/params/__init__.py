"""Canonical parameter spec for Dot queries (SQL, API, Looker, dbt SL, Cube).

Public surface:
- `CanonicalParam` / `ParamType` — the schema every adapter consumes
- `ParamResolutionError` — raised when a value can't be safely resolved
- `rewrite_params` — SQL-side substitution (moved from `app.app_params`)
- `get_default_param_values` — merge dot-config defaults into values dict
- `coerce_param_dict` — build CanonicalParam from a dot-config JSON dict
"""

from dot_apps.params.model import (
    CanonicalParam,
    ParamResolutionError,
    ParamType,
    coerce_param_dict,
    is_valid_identifier,
)
from dot_apps.params.rewrite import get_default_param_values, rewrite_params

__all__ = [
    "CanonicalParam",
    "ParamType",
    "ParamResolutionError",
    "coerce_param_dict",
    "is_valid_identifier",
    "rewrite_params",
    "get_default_param_values",
]
