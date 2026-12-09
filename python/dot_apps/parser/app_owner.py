"""Pure-Python app owner metadata helpers (extracted for standalone dot-apps)."""

from __future__ import annotations

from collections.abc import Iterable

from bs4 import BeautifulSoup, SoupStrainer, Tag

from dot_apps.parser.app_query_bodies import mask_query_bodies

# v2 writes bare `owner`; v1 wrote `dot:owner`. Both name the same claim.
_OWNER_META_NAMES = frozenset({"owner", "dot:owner"})


def _tag_attr(tag: Tag, name: str) -> str | None:
    val = tag.get(name)
    if val is None:
        return None
    if isinstance(val, list):
        return " ".join(str(v) for v in val)
    return str(val)


def normalize_owner(raw: str | None) -> str:
    return (raw or "").strip().lower()


def owner_meta_tags(soup: BeautifulSoup) -> list[Tag]:
    return [tag for tag in soup.find_all("meta") if (_tag_attr(tag, "name") or "").strip().lower() in _OWNER_META_NAMES]


def owner_from_meta_tags(tags: Iterable[Tag]) -> str:
    """Return the normalized owner claim only when every owner meta tag agrees."""
    claims = {normalize_owner(_tag_attr(tag, "content")) for tag in tags}
    return claims.pop() if len(claims) == 1 else ""


def claimed_owner(source: str) -> str:
    masked_source, _mask = mask_query_bodies(source or "")
    soup = BeautifulSoup(masked_source, "html.parser", parse_only=SoupStrainer("meta"))
    return owner_from_meta_tags(owner_meta_tags(soup))


__all__ = [
    "claimed_owner",
    "normalize_owner",
    "owner_from_meta_tags",
    "owner_meta_tags",
]
