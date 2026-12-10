"""JSON serialization helpers for query results, Plotly figures, and NumPy/pandas values."""

from __future__ import annotations

import dataclasses
import enum
import math
import uuid
from collections.abc import Callable
from datetime import date, datetime, time
from decimal import Decimal
from typing import Any


def _is_pandas_na(value: Any) -> bool:
    cls_name = type(value).__name__
    return cls_name in {"NaTType", "NAType"}


def to_jsonable(value: Any, *, default: Callable[[Any], Any] | None = None) -> Any:
    """Return a tree containing only JSON-native Python values.

    Matches Plotly's ``PlotlyJSONEncoder`` semantics for Plotly graph objects,
    NumPy arrays/scalars/masked arrays/datetime64, pandas Index/Series/
    Categorical/Timestamp/Timedelta/NA/NaT, Decimal, datetime/date/time,
    set/tuple, non-finite floats (mapped to ``None``), and arbitrary-precision
    Python integers (preserved without 64-bit truncation), without requiring
    ``orjson`` or ``msgspec``.

    Like ``PlotlyJSONEncoder``, a value with no known wire format raises
    ``TypeError``, so a chart holding one fails instead of shipping its repr.
    Callers that serialize arbitrary warehouse cells or event payloads pass
    ``default`` (e.g. ``str``), which is applied to such values at any depth.
    """
    if value is None:
        return None
    t = type(value)
    if t is str or t is bool or t is int:
        return value
    if t is float:
        return None if not math.isfinite(value) else value
    if t is dict:
        return {str(k): to_jsonable(v, default=default) for k, v in value.items()}
    if t is list:
        return [to_jsonable(v, default=default) for v in value]
    if _is_pandas_na(value):
        return None

    # Nested Plotly graph objects (e.g. go.scatter.Marker)
    to_plotly_json = getattr(value, "to_plotly_json", None)
    if callable(to_plotly_json):
        return to_jsonable(to_plotly_json(), default=default)

    if isinstance(value, bool):
        return bool(value)
    if isinstance(value, int):
        return int(value)
    if isinstance(value, float):
        return None if not math.isfinite(value) else float(value)
    if isinstance(value, str):
        return str(value)
    if isinstance(value, Decimal):
        f = float(value)
        return None if not math.isfinite(f) else f
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    if isinstance(value, dict):
        return {str(k): to_jsonable(v, default=default) for k, v in value.items()}
    if isinstance(value, (list, tuple, set, frozenset)):
        return [to_jsonable(v, default=default) for v in value]
    # orjson-native types (Dot's encoder accepted them without a hook)
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, enum.Enum):
        return to_jsonable(value.value, default=default)
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        return {f.name: to_jsonable(getattr(value, f.name), default=default) for f in dataclasses.fields(value)}

    # NumPy / Pandas types — lazy import keeps startup light for plain JSON trees
    import numpy as np
    import pandas as pd

    if value is pd.NA or value is pd.NaT or value is np.ma.masked:
        return None
    if isinstance(value, pd.Timestamp):
        return value.isoformat()
    if isinstance(value, pd.Timedelta):
        return value.isoformat()
    if isinstance(value, np.datetime64):
        return None if np.isnat(value) else str(np.datetime_as_string(value))
    if isinstance(value, np.ma.MaskedArray):
        return to_jsonable(value.tolist(), default=default)
    if isinstance(value, np.ndarray):
        if value.dtype.kind == "M":
            return to_jsonable(np.datetime_as_string(value).tolist(), default=default)
        return to_jsonable(value.tolist(), default=default)
    if isinstance(value, np.generic):
        return to_jsonable(value.item(), default=default)

    # pandas containers (Index, Series, Categorical, ExtensionArray) expose tolist();
    # check tolist() before item(), which rejects multi-item containers.
    # Convert outside the try so an unknown element raises instead of being
    # swallowed and retried as the whole container.
    for method in ("tolist", "item"):
        convert = getattr(value, method, None)
        if callable(convert):
            try:
                converted = convert()
            except Exception:
                continue
            return to_jsonable(converted, default=default)
    isoformat = getattr(value, "isoformat", None)
    if callable(isoformat):
        try:
            return isoformat()
        except Exception:
            pass
    if default is not None:
        return to_jsonable(default(value))
    raise TypeError(f"Object of type {t.__name__} is not JSON serializable")
