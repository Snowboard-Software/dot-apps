"""Pure-Python app owner metadata helpers (extracted for standalone dot-apps)."""

from __future__ import annotations

import re

from bs4 import BeautifulSoup, Tag

from dot_apps.parser.app_query_bodies import mask_query_bodies

_OWNER_META_NAME = "owner"


def normalize_owner(raw: str | None) -> str:
    return (raw or "").strip().lower()


def owner_meta_tags(soup: BeautifulSoup) -> list[Tag]:
    return [
        tag
        for tag in soup.find_all("meta")
        if (tag.get("name") or "").strip().lower() == _OWNER_META_NAME
    ]


def owner_from_meta_tags(tags: list[Tag]) -> str:
    for tag in tags:
        content = normalize_owner(tag.get("content"))
        if content:
            return content
    return ""


def claimed_owner(source: str) -> str:
    masked = mask_query_bodies(source)
    soup = BeautifulSoup(masked.html, "html.parser")
    return owner_from_meta_tags(owner_meta_tags(soup))
