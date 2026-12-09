"""In-query helper SDK importable inside `<query type="python">` blocks:

from dot import app_dir, params, viewer, load_df, save_df, save_figure, load_file, load_file_df, set_message
"""

from __future__ import annotations

import base64
import json
import math
import os
from datetime import date, datetime, time
from decimal import Decimal
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

_ACTIVE_WORK_DIR: Path | None = None
_ACTIVE_APP_DIR: Path | None = None
_DEFAULT_QUERY_NAME: str = "result"
_UPLOAD_FILES: dict[str, dict[str, Any]] = {}

# Mutable dicts updated in-place per run so `from dot import params, viewer` stays valid
# across warm worker pool invocations.
params: dict[str, Any] = {}
viewer: dict[str, Any] = {}


def _begin_run(work_dir: Path, meta: dict[str, Any]) -> None:
    global _ACTIVE_WORK_DIR, _ACTIVE_APP_DIR, _DEFAULT_QUERY_NAME
    _ACTIVE_WORK_DIR = Path(work_dir)
    raw_app_dir = meta.get("app_dir")
    _ACTIVE_APP_DIR = Path(str(raw_app_dir)) if raw_app_dir else None
    _DEFAULT_QUERY_NAME = str(meta.get("query_name") or "result")
    params.clear()
    params.update(meta.get("params") or {})
    viewer.clear()
    viewer.update(meta.get("viewer") or {})
    _UPLOAD_FILES.clear()
    _UPLOAD_FILES.update(meta.get("uploads") or {})


def _end_run() -> None:
    global _ACTIVE_WORK_DIR, _ACTIVE_APP_DIR, _DEFAULT_QUERY_NAME
    _ACTIVE_WORK_DIR = None
    _ACTIVE_APP_DIR = None
    _DEFAULT_QUERY_NAME = "result"
    params.clear()
    viewer.clear()
    _UPLOAD_FILES.clear()


def app_dir() -> Path:
    """Return the directory containing the running `.app` file (or work dir in strict sandbox)."""
    if _ACTIVE_APP_DIR is not None:
        return _ACTIVE_APP_DIR
    return _work_dir()


def _work_dir() -> Path:
    if _ACTIVE_WORK_DIR is not None:
        return _ACTIVE_WORK_DIR
    return Path(os.environ["DOT_APPS_WORK_DIR"])


def _inputs_dir() -> Path:
    return _work_dir() / "inputs"


def _outputs_dir() -> Path:
    d = _work_dir() / "outputs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _bootstrap_from_env() -> None:
    raw_wd = os.environ.get("DOT_APPS_WORK_DIR")
    if not raw_wd:
        return
    wd = Path(raw_wd)
    meta_path = wd / "meta.json"
    meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
    _begin_run(wd, meta)


# Cold-start compatibility (e.g. Bubblewrap mode or direct script invocation)
_bootstrap_from_env()


def _safe_name(name: str) -> str:
    cleaned = Path(str(name)).name
    if not cleaned or cleaned in {".", ".."}:
        raise ValueError(f"Invalid dataset/figure name: {name!r}")
    return cleaned


def _decode_bdata(obj: dict[str, Any]) -> Any:
    """Decode Plotly v6+ binary-typed array dicts into plain Python lists for Plotly.js 2.x/3.x compatibility."""
    raw_b64 = obj.get("bdata")
    dtype_str = obj.get("dtype")
    if not isinstance(raw_b64, str) or not isinstance(dtype_str, str):
        return obj
    try:
        arr = np.frombuffer(base64.b64decode(raw_b64), dtype=np.dtype(dtype_str))
        shape = obj.get("shape")
        if isinstance(shape, str) and shape.strip():
            dims = tuple(int(part.strip()) for part in shape.split(",") if part.strip())
            if dims:
                arr = arr.reshape(dims)
        return _clean_plotly_value(arr.tolist())
    except Exception:
        return obj


def _clean_plotly_value(value: Any) -> Any:
    if value is None or type(value).__name__ in {"NaTType", "NAType"}:
        return None
    if isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return None if (math.isnan(value) or math.isinf(value)) else value
    if isinstance(value, Decimal):
        f = float(value)
        return None if (math.isnan(f) or math.isinf(f)) else f
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, np.ndarray):
        return _clean_plotly_value(value.tolist())
    if isinstance(value, (pd.Series, pd.Index)):
        return _clean_plotly_value(value.tolist())
    if isinstance(value, np.generic):
        return _clean_plotly_value(value.item())
    if isinstance(value, dict):
        if "bdata" in value and "dtype" in value and set(value.keys()).issubset({"bdata", "dtype", "shape"}):
            return _decode_bdata(value)
        return {str(k): _clean_plotly_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_clean_plotly_value(v) for v in value]
    return str(value)


def load_df(name: str) -> pd.DataFrame:
    """Load an upstream query's DataFrame declared in `inputs="..."`."""
    safe = _safe_name(name)
    feather_path = _inputs_dir() / f"{safe}.feather"
    if feather_path.exists():
        return pd.read_feather(feather_path)
    parquet_path = _inputs_dir() / f"{safe}.parquet"
    if parquet_path.exists():
        return pd.read_parquet(parquet_path)
    json_path = _inputs_dir() / f"{safe}.json"
    if json_path.exists():
        return pd.read_json(json_path, orient="records")
    available = sorted(
        {p.stem for p in _inputs_dir().glob("*.feather")}
        | {p.stem for p in _inputs_dir().glob("*.parquet")}
        | {p.stem for p in _inputs_dir().glob("*.json")}
    )
    raise FileNotFoundError(
        f"Input dataset '{name}' not found. Declare it in `inputs=\"{name}\"` on <query>. Available inputs: {available}"
    )


def save_df(df: pd.DataFrame | list[dict[str, Any]], name: str | None = None) -> None:
    """Persist a DataFrame (or list of dicts) as this query's output table."""
    target_name = _safe_name(name or _DEFAULT_QUERY_NAME)
    if not isinstance(df, pd.DataFrame):
        df = pd.DataFrame(df)
    out_path = _outputs_dir() / f"{target_name}.parquet"
    df.to_parquet(out_path, index=False)


def save_figure(fig: Any, name: str | None = None) -> None:
    """Persist a Plotly Figure (or Plotly JSON dict) for `<chart type="plotly">`."""
    target_name = _safe_name(name or _DEFAULT_QUERY_NAME)
    if hasattr(fig, "to_plotly_json"):
        payload = fig.to_plotly_json()
    elif hasattr(fig, "to_dict"):
        payload = fig.to_dict()
    elif isinstance(fig, dict):
        payload = fig
    else:
        raise TypeError("save_figure expects a Plotly Figure or dict")
    cleaned = _clean_plotly_value(payload)
    out_path = _outputs_dir() / f"{target_name}.figure.json"
    out_path.write_text(json.dumps(cleaned, allow_nan=False), encoding="utf-8")


def set_message(message: str) -> None:
    """Attach a user-facing status/confirmation message (especially for action queries)."""
    out_path = _outputs_dir() / "_message.txt"
    out_path.write_text(str(message), encoding="utf-8")


def load_file(param_name: str) -> Path | None:
    """Return the local file Path for an uploaded `<filter type="file">` parameter, or None."""
    info = _UPLOAD_FILES.get(param_name)
    if not info:
        return None
    p = Path(info["path"])
    return p if p.exists() else None


def load_file_df(param_name: str) -> pd.DataFrame:
    """Read an uploaded CSV, Parquet, JSON, or Excel file filter directly into a DataFrame."""
    path = load_file(param_name)
    if path is None:
        return pd.DataFrame()
    ext = path.suffix.lower()
    if ext == ".parquet":
        return pd.read_parquet(path)
    if ext == ".json":
        return pd.read_json(path)
    if ext in {".xlsx", ".xls"}:
        return pd.read_excel(path)
    return pd.read_csv(path)
