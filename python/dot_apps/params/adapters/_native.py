"""Shared primitives for native semantic-connector parameter adapters."""

from __future__ import annotations

import re
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

from dot_apps.params.model import ParamResolutionError


_NUMBER_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$")
_TOGGLES = {
    "true": True,
    "1": True,
    "yes": True,
    "on": True,
    "false": False,
    "0": False,
    "no": False,
    "off": False,
}


def parse_date(value: Any, name: str, connector: str) -> date:
    text = str(value).strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text) is None:
        raise ParamResolutionError(f"${name}: {value!r} is not a {connector} date (expected YYYY-MM-DD).")
    try:
        return date.fromisoformat(text)
    except ValueError as exc:
        raise ParamResolutionError(f"${name}: {value!r} is not a valid calendar date.") from exc


def exclusive_end(value: Any, name: str, connector: str) -> str:
    try:
        return (parse_date(value, name, connector) + timedelta(days=1)).isoformat()
    except OverflowError as exc:
        raise ParamResolutionError(f"${name}: date-range end {value!r} cannot be advanced by one day.") from exc


def finite_number(value: Any, name: str, connector: str) -> tuple[str, Decimal]:
    if isinstance(value, bool):
        raise ParamResolutionError(f"${name}: boolean {value!r} is not a number.")
    text = str(value).strip()
    if len(text) > 128 or _NUMBER_RE.fullmatch(text) is None:
        raise ParamResolutionError(f"${name}: {value!r} is not a finite {connector} number.")
    try:
        parsed = Decimal(text)
    except InvalidOperation as exc:
        raise ParamResolutionError(f"${name}: {value!r} is not a finite {connector} number.") from exc
    if not parsed.is_finite():
        raise ParamResolutionError(f"${name}: {value!r} is not a finite {connector} number.")
    return (text[1:] if text.startswith("+") else text), parsed


def coerce_toggle(value: Any) -> bool | None:
    """Coerce URL/native connector toggle values to real booleans."""
    if isinstance(value, bool):
        return value
    return _TOGGLES.get(str(value).strip().lower())


def toggle(value: Any, name: str) -> bool:
    resolved = coerce_toggle(value)
    if resolved is None:
        raise ParamResolutionError(f"${name}: {value!r} is not a boolean toggle value.")
    return resolved
