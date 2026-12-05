"""Card ID resolution helpers for parsed `.app` documents."""

from __future__ import annotations

from dot_apps.parser.app_models import DotDocument, DotNode

_CARD_TAGS = frozenset({"chart", "data-table", "kpis", "kpi"})


def next_unique_card_id(base: str, used: set[str]) -> str:
    resolved = base
    suffix = 2
    while resolved in used:
        resolved = f"{base}-{suffix}"
        suffix += 1
    used.add(resolved)
    return resolved


def kpi_tile_owns_card(tile_source: str | None, strip_source: str | None) -> bool:
    return bool(tile_source) and tile_source != strip_source


def _walk_cards(node: DotNode, parent: DotNode | None = None) -> list[DotNode]:
    out: list[DotNode] = []
    if node.tag in _CARD_TAGS and not (node.tag == "kpi" and parent is not None and parent.tag == "kpis"):
        out.append(node)
    for child in node.children:
        out.extend(_walk_cards(child, node))
    return out


def resolve_card_ids(doc: DotDocument) -> None:
    used: set[str] = set()
    for card in _walk_cards(doc.body):
        base = card.attrs.get("id") or card.attrs.get("source") or card.tag
        card_id = next_unique_card_id(base, used)
        card.attrs["id"] = card_id
        if card.tag == "kpis":
            strip_source = card.attrs.get("source")
            for child in card.children:
                if child.tag != "kpi":
                    continue
                own = child.attrs.get("source")
                if own and kpi_tile_owns_card(own, strip_source):
                    child.attrs["id"] = next_unique_card_id(own, used)
                else:
                    child.attrs["id"] = card_id
