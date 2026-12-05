"""Pure-Python app owner metadata helpers (extracted for standalone dot-apps)."""

from __future__ import annotations

from bs4 import BeautifulSoup, Tag

from dot_apps.parser.app_query_bodies import mask_query_bodies

_OWNER_META_NAME = "owner"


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
    return [tag for tag in soup.find_all("meta") if (_tag_attr(tag, "name") or "").strip().lower() == _OWNER_META_NAME]


def owner_from_meta_tags(tags: list[Tag]) -> str:
    for tag in tags:
        content = normalize_owner(_tag_attr(tag, "content"))
        if content:
            return content
    return ""


def claimed_owner(source: str) -> str:
    masked_source, _mask = mask_query_bodies(source)
    soup = BeautifulSoup(masked_source, "html.parser")
    return owner_from_meta_tags(owner_meta_tags(soup))
