"""Parse .app files (v2 format) into a validated DotDocument AST.

The v2 `.app` format uses custom HTML-ish tags without a `dot-` prefix:

- Declarations in `<head>`: `<theme>`, `<filter>`, `<query>`
- Layout in `<body>`: `<chart>`, `<kpis>/<kpi>`, `<data-table>`, `<grid>`,
  `<row>`, `<if>`, `<alert>`, `<tabs>/<tab>`, `<filter-bar>`
- File-level metadata via standard `<meta>` tags with bare names
  (`owner`, `lead-table`, `refresh`) — no `dot:` namespace.

Uses BeautifulSoup with the `html.parser` backend for `sourceline`
tracking. This is a hard cutover from v1; the old `<script
type="application/sql+request">` + `data-dot-*` vocabulary is gone.
Run `scripts/migrate_app_v1_to_v2.py` over stored apps to upgrade.
"""

from __future__ import annotations

import math
import re
import textwrap
from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from difflib import get_close_matches
from typing import Any

from bs4 import BeautifulSoup, Comment, NavigableString, Tag

from dot_apps.params.model import is_valid_identifier
from dot_apps.parser.app_models import (
    CompilationError,
    DotConfig,
    DotDocument,
    DotNode,
    DotParam,
    DotQuery,
    DotTheme,
    visible_params,
)
from dot_apps.parser.app_owner import normalize_owner, owner_from_meta_tags, owner_meta_tags
from dot_apps.parser.app_query_bodies import (
    QueryBodyMask,
    authored_python,
    authored_text,
    find_unclosed_query_lines,
    mask_markdown_bodies,
    mask_query_bodies,
    restore_query_bodies,
)
from dot_apps.parser.app_table_spec import CARD_ATTRS, table_markup_errors, table_query_columns, unread_attrs
from dot_apps.parser.app_viewer_scope import looks_like_viewer_token, viewer_default_type_error, viewer_token

# ── v2 vocabulary ─────────────────────────────────────────────────────

# <query type="..."> → canonical AST kind. `type="sql"` is the default
# natural-language request form (what v1 called `application/sql+request`).
# `type="raw-sql"` is the escape hatch for literal SQL.
_V2_QUERY_TYPES: dict[str, str] = {
    "sql": "sql_request",
    "raw-sql": "sql",
    "python": "python",
    # `type="looker"` is a UX affordance for authors targeting a Looker
    # explore. It collapses to `sql_request`: request_dataframe already
    # emits `explore(...)` semantic SQL when the lead-table's connection
    # is Looker, and run_query routes that to the Looker connector.
    "looker": "sql_request",
    # `type="malloy"` executes literal Malloy (`run: ...`) directly when literal
    # syntax or `model=` is present, and falls back to `sql_request` for Dot Cloud
    # NL prose backed by a `.app.lock`.
    "malloy": "malloy",
    "raw-malloy": "malloy",
    "dbt-sl": "dbt_sl_request",
    # `type="cube"` mirrors looker: request_dataframe emits Cube query JSON when the
    # lead-table's connection is Cube, and run_query routes it to the Cube connector.
    "cube": "sql_request",
    # Inline JSON data source — body is a JSON array. No connection or
    # lead-table needed; the compiler streams it straight into the
    # dataset. Useful for fixture data and handcrafted small tables.
    "data": "data",
}

# A semantic `type=` names the connector its lead table must resolve to.
_DECLARED_QUERY_TYPES: dict[str, str] = {"looker": "looker", "malloy": "malloy", "cube": "cubejs"}

# <filter type="..."> → canonical CanonicalParam type (hyphen → snake_case).
_V2_FILTER_TYPES: dict[str, str] = {
    "select": "select",
    "multi-select": "multi_select",
    "searchable-multi-select": "searchable_multi_select",
    "toggle": "toggle",
    "number": "number",
    "date": "date",
    "date-range": "date_range",
    "relative-date": "relative_date",
    "text": "text",
    "identifier": "identifier",
    "json": "json",
    # One dropdown over a hierarchy (Category → Subcategory → Product): a
    # searchable checkbox tree whose value is the picked paths, threaded into
    # SQL as one predicate `$name` over the `levels=` columns.
    "tree": "tree",
    # Widget sugar — richer control chrome with standard value semantics.
    # `segmented` is a single-value button row (→ select), `slider` a numeric
    # track (→ number), `pills` a multi-value chip set (→ multi_select). The
    # chosen widget is captured separately as `widget=` so SQL threading still
    # uses the canonical type. Pair with `scope="view"` for client-side
    # (no-re-query) view controls.
    "segmented": "select",
    "slider": "number",
    "pills": "multi_select",
    "file": "file",
}

# Raw `type=` values that are really a widget choice over a canonical type.
_WIDGET_SUGAR_TYPES: frozenset[str] = frozenset({"segmented", "slider", "pills"})

# Request-form kinds need a lead-table hint for the compile LLM.
_REQUEST_FORM_KINDS = frozenset({"sql_request", "dbt_sl_request"})

# Tags skipped when building the body layout tree. Only declarations the
# parser handles separately and standard HTML metadata that doesn't make
# sense in the body. `<script>`, `<style>`, and `<link>` are preserved
# inline so authors can embed external libraries (reveal.js, gsap, etc.)
# and custom CSS directly in their app body. The frontend mounts them via
# document.createElement so scripts actually execute.
_SKIP_TAGS = frozenset({"meta", "title", "theme", "filter", "query"})

# Shared charset for `<section id>` and `<filter name>`. Dots are excluded by
# construction: `.` is the reserved separator in qualified `"{section}.{name}"`
# param keys, so a bare name can never collide with a qualified key.
_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*$")

# A <section> becomes a filter scope only by opting in with scope="filters" —
# never merely by containing a <filter>. Keeps existing layout sections that
# happen to wrap a filter on the untouched file-level path.
_SECTION_SCOPE_MARKER = "filters"

# Optional hint, passed to the viz LLM as prose: it steers, `request=` decides.
# An unlisted value is a hard compile error, so every shape the prompt teaches
# belongs here, plus the types the frontend draws without an LLM.
VALID_CHART_TYPES = frozenset(
    {
        "kpi",
        "gauge",
        "line",
        "bar",
        "bar-h",
        "stacked-bar",
        "stacked-bar-100",
        "diverging-bar",
        "area",
        "scatter",
        "bubble",
        "pie",
        "heatmap",
        "map",
        "waterfall",
        "treemap",
        "funnel",
        "combo",
        "plotly",
    }
)

# Chart types the frontend renders itself from the query's first row. No viz
# LLM is involved, and each is bound to the `col` it prints, so they carry
# `<kpi>`'s column contract rather than a chart's "whatever the LLM emits".
# DotChartCard draws them itself, outside the chart kit.
ONE_ROW_CHART_TYPES = frozenset({"kpi", "gauge"})

# Chart types the frontend draws itself from the WHOLE result set (not one row):
# no viz LLM, no Plotly figure. `<chart type="heatmap" x= y= value=>` names its
# columns the way `<kpi col=>` does; omitted, the frontend infers them from the
# shape (first column, second column, last numeric column, or one label column
# plus numeric columns as the x axis). They never join ONE_ROW_CHART_TYPES, whose
# consumers assume "one value off the first row".
NATIVE_MATRIX_CHART_TYPES = frozenset({"heatmap"})

# Chart types the native kit (ui/src/components/charts) draws from the whole
# result set **once the markup names its columns**: `<chart type="bar" x= y=>`
# is drawn by Dot with no viz LLM call and no Plotly figure, while the same tag
# carrying prose keeps today's path, so every existing app renders as it did.
# Each spelling is a shape the type already fixes (`bar-h` horizontal,
# `stacked-bar-100` a 100% stack, `area` a filled line) and maps to the card
# `kind` of the component that draws it.
NATIVE_CARTESIAN_CHART_TYPES: dict[str, str] = {
    "bar": "bar",
    "bar-h": "bar",
    "stacked-bar": "bar",
    "stacked-bar-100": "bar",
    "line": "line",
    "area": "line",
    "combo": "combo",
}
# A pie has no axes; the markup still writes x/y and the card maps them onto
# the component's `label` / `value`, so it takes the same gate as the rest.
NATIVE_PIE_CHART_TYPES: dict[str, str] = {"pie": "pie"}
NATIVE_COLUMN_CHART_TYPES: dict[str, str] = {
    **NATIVE_CARTESIAN_CHART_TYPES,
    **NATIVE_PIE_CHART_TYPES,
    "waterfall": "waterfall",
    "treemap": "treemap",
    "scatter": "scatter",
    "bubble": "scatter",
}

# Whether a chart *is* native is a question about the node, not its type: every
# kind in `NATIVE_COLUMN_CHART_TYPES` is native only once the markup names its
# columns, so `native_chart_kind` below is the one answer, and there is no "set
# of native types" for a caller to consult instead of it.

# Values `<chart type="heatmap">` accepts for its two enum attributes; a typo
# would silently fall back to the default, so both are validated like `fmt`.
VALID_HEATMAP_COLOR_SCALES = frozenset({"auto", "sequential", "diverging"})

# Bar coloring modes for `<chart color-by="...">`: `sign` colours a bar by
# whether it sits above or below zero. Omit it for the palette.
VALID_COLOR_BY = frozenset({"sign"})

# The kit's `[Boolean, String]` tri-state (`show-values`, `legend`, `markers`,
# `last-value`) and its plain booleans. A bare attribute (`<chart show-values>`)
# arrives as the empty string and is true in both, never a third state.
VALID_CHART_TRISTATE = frozenset({"", "auto", "true", "false"})
VALID_CHART_BOOLEAN = frozenset({"", "true", "false"})


def _valid_values(valid: Iterable[str]) -> str:
    """The values an attribute accepts, for its error message. A bare attribute
    has no text to print, so it says so."""
    return ", ".join(sorted(v or "(bare)" for v in valid))


# The values each enum attribute of a chart the kit draws accepts, on whichever
# kinds read it (`NATIVE_CHART_ATTRS`). The components take typed props, so an
# unvalidated typo would fall back to a default and the author would never
# learn. A value is read case-folded and trimmed and written back as listed, so
# the frontend still compares one spelling.
NATIVE_CHART_ENUM_ATTRS: dict[str, frozenset[str]] = {
    "orientation": frozenset({"v", "h"}),
    "x-type": frozenset({"auto", "category"}),
    "mode": frozenset({"single", "grouped", "stacked", "stacked-100"}),
    "sort": frozenset({"asc", "desc", "none"}),
    "tooltip-sort": frozenset({"value", "series", "stack"}),
    "step": frozenset({"", "true", "false", "after"}),
    "show-values": VALID_CHART_TRISTATE,
    "legend": VALID_CHART_TRISTATE,
    "controls": VALID_CHART_BOOLEAN,
    "markers": VALID_CHART_TRISTATE,
    "last-value": VALID_CHART_TRISTATE,
    "points-only": VALID_CHART_BOOLEAN,
    "stacked": VALID_CHART_BOOLEAN,
    "area": VALID_CHART_BOOLEAN,
    "y-zero": VALID_CHART_BOOLEAN,
    "donut": VALID_CHART_BOOLEAN,
    "round-base": VALID_CHART_BOOLEAN,
    "round-segments": VALID_CHART_BOOLEAN,
    "stack-total": VALID_CHART_BOOLEAN,
    "density": frozenset({"auto", "points", "bins"}),
    "color-scale": VALID_HEATMAP_COLOR_SCALES,
    "color-by": VALID_COLOR_BY,
}
# Spellings apps wrote while these charts were still drawn by the viz LLM and
# the attribute did nothing; `vertical` is also the word a `<control>`
# takes for a side rail. Each is written back as the value it means, and a typo
# is still refused by name.
NATIVE_CHART_ENUM_ALIASES: dict[str, dict[str, str]] = {
    "orientation": {"vertical": "v", "horizontal": "h"},
}
# How a bar or a line draws its reported bounds (`lower` / `upper`): a shaded
# band, or error bars.
VALID_CHART_INTERVALS = frozenset({"band", "error"})
# Attributes that are a number or nothing: `Number("tall")` is NaN and the
# chart would silently take its default height.
NATIVE_CHART_NUMBER_ATTRS: tuple[str, ...] = ("height", "top", "tooltip-max")
# Numbers with a range, in the component's own units: pixels for the corners and
# a point's radius, a share for a point's opacity.
NATIVE_CHART_RANGE_ATTRS: dict[str, tuple[float, float]] = {
    "radius": (0, 24),
    "point-radius": (0.5, 12),
    "point-opacity": (0, 1),
}

# The hover card's own surface, designed once for every chart type the way the
# annotation children are (ui/src/components/charts/tooltipSpec.js):
# `tooltip-extra` names columns the query returned that the chart does not plot,
# `tooltip-sort` orders the rows, `tooltip-max` caps them with a `+ N more`
# line, `tooltip-total` turns the sum on or off and names it.
#
# Which kinds answer for which is in `NATIVE_CHART_ATTRS`. A pie's card names
# one slice, so there is nothing there to order, to cap or to total, it takes
# the extras alone, read off that slice's own row. A heatmap takes none: its
# rows are a pivot rather than a row behind each reading, and a per-row reading
# is what `size` / `size-label` already are. Saying so is the whole reason these
# are refused by name, an attribute that draws nothing and says nothing is the
# silent no-op every other one on these charts is checked to prevent.
TOOLTIP_ATTRS: tuple[str, ...] = ("tooltip-extra", "tooltip-sort", "tooltip-max", "tooltip-total")

# What each kind the kit draws reads, beyond the attributes every card takes
# (`CARD_ATTRS`): the props `nativeChart` (ui/src/components/charts/appChart.js)
# builds for it, plus `interval*` and `facet*`, which the card's NativeChart and
# FacetChart read. One table, so the value checks, the refusals and the
# `chart_attribute_unknown` advisory cannot disagree about what a chart reads;
# tests/fixtures/native_chart_contract.json carries it to the kit, whose spec
# checks every entry against the props `nativeChart` builds, both ways.
_DRAWN_ATTRS = frozenset({"fmt", "currency", "controls", "click-filter"})
_CARTESIAN_ATTRS = _DRAWN_ATTRS | frozenset(
    {"x", "y", "series", "x-type", "orientation", "top", "show-values", "legend", "colors", *TOOLTIP_ATTRS}
)
_BAR_MARK_ATTRS = frozenset({"radius", "round-base", "round-segments"})
_LINE_MARK_ATTRS = frozenset({"stacked", "markers", "step", "last-value", "points-only", "dash-series", "y-zero"})
_INTERVAL_ATTRS = frozenset({"interval", "lower", "upper", "interval-label"})
_FACET_ATTRS = frozenset({"facet", "facet-columns"})
NATIVE_CHART_ATTRS: dict[str, frozenset[str]] = {
    "bar": _CARTESIAN_ATTRS
    | _BAR_MARK_ATTRS
    | _INTERVAL_ATTRS
    | _FACET_ATTRS
    | {"mode", "sort", "color-by", "stack-total"},
    "line": _CARTESIAN_ATTRS | _LINE_MARK_ATTRS | _INTERVAL_ATTRS | _FACET_ATTRS | {"area"},
    "combo": _CARTESIAN_ATTRS
    | _BAR_MARK_ATTRS
    | _LINE_MARK_ATTRS
    | {"bars", "lines", "right", "right-fmt", "right-currency", "right-label", "sort"},
    "pie": _DRAWN_ATTRS
    | {"x", "y", "donut", "radius", "top", "sort", "share-label", "show-values", "legend", "colors", "tooltip-extra"},
    "heatmap": _DRAWN_ATTRS | {"x", "y", "value", "size", "size-label", "color-scale", "show-values"},
    "waterfall": _DRAWN_ATTRS | {"x", "y", "role", "radius", "colors", "legend", "show-values"},
    "treemap": _DRAWN_ATTRS | {"path", "x", "series", "y", "radius", "colors"},
    "scatter": _DRAWN_ATTRS
    | _FACET_ATTRS
    | {
        "x",
        "y",
        "series",
        "size",
        "label",
        "x-fmt",
        "size-fmt",
        "density",
        "point-radius",
        "point-opacity",
        "colors",
        "legend",
    },
}
# What a kind reads only across a facet's panels: a faceted line orders the
# categories every panel shares (`facetPlan`), where a single line keeps the
# rows' order.
NATIVE_CHART_FACET_ATTRS: dict[str, frozenset[str]] = {"line": frozenset({"sort"})}
# Kit vocabulary refused by name on a kind that does not read it, rather than
# only advised against: each came with the attribute's first native kinds, so no
# app written before them carries one on another kind.
NATIVE_CHART_KIND_BOUND_ATTRS = (
    "radius",
    "point-radius",
    "point-opacity",
    "round-base",
    "round-segments",
    "density",
    "stack-total",
)
# Spellings an author reaches for, from Plotly Express and from the attributes a
# generated (Plotly) figure takes, that mean one the kit reads.
_CHART_NEAR_MISSES = {
    "barmode": "mode",
    "facet_col": "facet",
    "facet-col": "facet",
    "facet_row": "facet",
    "hover_data": "tooltip-extra",
    "hover-data": "tooltip-extra",
    # On a chart a tooltip is its hover card; the card's sentence about its metric is `definition`.
    "tooltip": "tooltip-extra",
    "help": "definition",
    "show-point-values": "show-values",
    "point-values-on": "show-values",
    "group-by": "series",
}

# `<chart>` children: annotations the kit renders into a chart's default slot.
# Each tag's attributes are its component's props (ChartNote, RefLine, RefBand,
# ChartHighlight, ChartDelta, ChartTrend), one set designed once for every
# chart type, and `needs` names the attribute groups it cannot draw without:
# one of each group.
CHART_ANNOTATION_ATTRS: dict[str, frozenset[str]] = {
    "note": frozenset({"x", "y", "at", "of", "text", "placement", "axis", "weight"}),
    "ref-line": frozenset({"x", "y", "at", "of", "label", "axis", "weight"}),
    "ref-band": frozenset({"x1", "x2", "y1", "y2", "label", "axis", "weight"}),
    "highlight": frozenset({"x", "x1", "x2", "y", "y1", "y2", "at", "of", "label", "axis", "weight"}),
    "delta": frozenset({"from", "to", "of", "label", "axis", "weight"}),
    "trend": frozenset({"of", "label", "axis", "weight"}),
    # The one annotation whose attributes name **columns of a second query**
    # rather than values on this chart: releases, price changes, outages and
    # campaigns live in a table, and there may be twenty of them (ChartMarkers).
    "markers": frozenset({"source", "x", "label", "kind", "until", "weight"}),
}
# Annotations whose attributes name columns on their own `source` rather than
# values on this chart: the `at` vocabulary and the `{reading}` vocabulary have
# nothing to say about them, and a column called `value` is not a placeholder.
COLUMN_ANNOTATION_TAGS = frozenset({"markers"})
# Attributes a child cannot draw without, and, where it marks one thing or
# another, the groups of which exactly one must be complete.
CHART_ANNOTATION_REQUIRED: dict[str, tuple[str, ...]] = {
    "note": ("text",),
    # Without all three there is nothing to draw: no rows, no position, no words.
    "markers": ("source", "x", "label"),
}
CHART_ANNOTATION_ALTERNATIVES: dict[str, tuple[tuple[str, ...], ...]] = {
    "note": (("x",), ("at",)),
    "ref-line": (("x",), ("y",), ("at",)),
    "ref-band": (("x1", "x2"), ("y1", "y2")),
    "highlight": (("x",), ("x1", "x2"), ("at",)),
    "delta": (("from", "to"),),
}

# `at` names a **reading** rather than a value the author typed, which is the
# whole point: a dashboard's author does not know that revenue peaked in April,
# and a hardcoded number goes stale when the window rolls forward. The words are
# a closed vocabulary because each one is a rule the kit has to be able to state:
# a typo would resolve to nothing and draw nothing, the silent no-op every
# other attribute here is validated to prevent.
#
# A **point** is a thing on the chart (a note pins to one, a highlight outlines
# one); a **level** is a height on the value axis (what a reference line marks).
# Every point word is also a level, the peak is both, so the two sets differ
# only by `mean` and `median`, which have no x to stand at.
ANNOTATION_POINT_WORDS = frozenset({"max", "min", "first", "last"})
ANNOTATION_LEVEL_WORDS = ANNOTATION_POINT_WORDS | {"mean", "median"}
ANNOTATION_AT_WORDS: dict[str, frozenset[str]] = {
    "note": ANNOTATION_POINT_WORDS,
    "highlight": ANNOTATION_POINT_WORDS,
    "ref-line": ANNOTATION_LEVEL_WORDS,
}
# The anchor `at` replaces on each tag: writing both leaves two answers to one
# question, and the kit would silently keep one of them.
ANNOTATION_AT_REPLACES: dict[str, tuple[tuple[str, str], ...]] = {
    "note": (("x", "which point"),),
    "highlight": (("x", "which point"), ("x1", "which point"), ("x2", "which point")),
    "ref-line": (("y", "which level"), ("x", "which point")),
}

# The readings a label may carry (`label="Average {value}"`), the ones its
# component fills (`READINGS` in ui/src/components/charts/annotationData.js,
# held to these by tests/fixtures/native_chart_contract.json). A brace naming
# anything else would print as written or drop the annotation, so it is refused
# by name, this is statically decidable, unlike whether the rows hold the series
# `of` asks for.
ANNOTATION_LABEL_ATTRS: tuple[str, ...] = ("label", "text")
ANNOTATION_READINGS = frozenset({"value", "x"})
ANNOTATION_READINGS_BY_TAG: dict[str, frozenset[str]] = {
    # A bracket stands between two x values, `{from}` and `{to}`, so there is no
    # one `{x}` for it to print; `{value}` is the later point's reading.
    "delta": frozenset({"value", "delta", "percent", "from", "to"}),
    # A band spans two values and a range has no one reading, so it fills no
    # placeholder, one left in its label would print with its braces.
    "ref-band": frozenset(),
}
_ANNOTATION_PLACEHOLDER_RE = re.compile(r"\{(\w+)\}")

# A value anchored to something a chart has none of points at a reading nobody
# reported, so each kind takes only the annotations it can draw. A grid provides
# bands and no axis scales, so a heatmap keeps the two that speak in labels; a
# ring provides one band per slice and no range to outline, so a pie keeps the
# note alone (`ChartHighlight` needs a range, `RefLine`, `RefBand`, `<delta>`
# and `<trend>` an axis).
HEATMAP_ANNOTATION_TAGS = frozenset({"note", "highlight"})
PIE_ANNOTATION_TAGS = frozenset({"note"})
ANNOTATION_TAGS_BY_KIND: dict[str, frozenset[str]] = {
    "heatmap": HEATMAP_ANNOTATION_TAGS,
    "pie": PIE_ANNOTATION_TAGS,
    "waterfall": frozenset(),
    "treemap": frozenset(),
    "scatter": frozenset(),
}
# A ring and a grid each draw one series, so there is nothing for `of` to pick
# out; naming one is a mistake worth saying rather than ignoring.
SINGLE_SERIES_KINDS = frozenset({"pie", "heatmap"})
VALID_ANNOTATION_PLACEMENTS = frozenset({"auto", "above", "below", "left", "right"})
VALID_ANNOTATION_AXES = frozenset({"left", "right"})
# How loudly an annotation speaks, one vocabulary for all seven kinds
# (ui/src/components/charts/annotationWeight.js). A reference line, a band, a
# trend and a change log default `quiet`; a note, an outline and a bracket
# `normal`; **nothing defaults `loud`**, because a chart where every annotation
# shouts says nothing. A closed vocabulary for the reason `at`'s is: a typo
# would resolve to the default and the author would never learn.
VALID_ANNOTATION_WEIGHTS = frozenset({"quiet", "normal", "loud"})

# The chart attrs that bind a `scope="view"` control to a card, plus the two
# per-chart shorthands that carry their own control. The binding grammar's other
# home is the frontend consumer, ui/src/utils/viewTransforms.js, keep the two
# in sync. Every one of them transforms the figure the viz LLM built, so a chart
# the frontend draws itself has nothing for them to act on
# (`validate_native_chart_view_transforms` in app_precompile.py).
# Charts and tables both bind view controls, but view-columns is table-only.
CHART_VIEW_BINDING_ATTRS = ("view-scale", "view-window", "view-normalize", "view-smooth", "view-series")
VIEW_BINDING_ATTRS = (*CHART_VIEW_BINDING_ATTRS, "view-columns")
VIEW_TRANSFORM_ATTRS = (*CHART_VIEW_BINDING_ATTRS, "scale-toggle", "range-selector")


def native_chart_kind(node: DotNode) -> str | None:
    """The card kind the frontend draws this `<chart>` as, or None when it takes
    the viz LLM and Plotly.

    KPI tiles, gauges and heatmaps are native by their type alone. Every other
    kit type is native once the markup names the columns it plots: `x` and
    either `y` or `series` on a cartesian chart or a pie, `x` and `y` on a
    waterfall or a scatter (and `size` on a bubble), `path` or `x` and `y` on a
    treemap. Naming them is what lets the kit draw without a model deciding
    anything.

    `<chart type="bar-h" variant="pills">` is the card's own pill rendering,
    translucent rows of label and value, HTML rather than SVG, and the author's
    explicit choice of it outranks the kit, so it is not a kit chart. The
    frontend's `nativeChartKind` answers the same for every kind the kit draws,
    and the two must agree (tests/fixtures/native_chart_contract.json holds them
    to it): a card the kit does not draw has no SVG for a hero clip to wait on,
    no rows to deliver in a chart's columns, and no slot for an annotation to
    live in. KPI tiles and gauges are the exception: DotChartCard draws them
    outside the kit, so `nativeChartKind` answers null for them."""
    if node.tag != "chart":
        return None
    chart_type = node.attrs.get("type", "")
    if chart_type in ONE_ROW_CHART_TYPES or chart_type in NATIVE_MATRIX_CHART_TYPES:
        return chart_type
    if chart_type == "bar-h" and node.attrs.get("variant") == "pills":
        return None
    kind = NATIVE_COLUMN_CHART_TYPES.get(chart_type)
    if kind == "waterfall":
        return kind if node.attrs.get("x") and node.attrs.get("y") else None
    if kind == "treemap":
        return kind if (node.attrs.get("path") or node.attrs.get("x")) and node.attrs.get("y") else None
    if kind == "scatter":
        return (
            kind
            if node.attrs.get("x") and node.attrs.get("y") and (chart_type != "bubble" or node.attrs.get("size"))
            else None
        )
    if kind and node.attrs.get("x") and (node.attrs.get("y") or node.attrs.get("series")):
        return kind
    return None


def native_chart_reads(node: DotNode, kind: str) -> frozenset[str]:
    """The attributes a chart of this kit kind reads, the card's own included."""
    faceted = NATIVE_CHART_FACET_ATTRS.get(kind, frozenset()) if node.attrs.get("facet") else frozenset()
    return CARD_ATTRS | NATIVE_CHART_ATTRS[kind] | faceted


def _kinds_reading(attr: str) -> list[str]:
    return sorted(kind for kind, reads in NATIVE_CHART_ATTRS.items() if attr in reads)


def native_chart_attribute_advice(node: DotNode) -> list[tuple[str, str, str]]:
    """`(attr, detail, hint)` for each attribute this chart's kind does not read.

    Advice, never a build error: the chart draws the same without them, and live
    apps carry some (`show-point-values` on several hundred native lines, from
    when Plotly drew them). What an advisory says is the one thing the author
    could not learn otherwise: which attribute was meant, or which kind reads it.

    `data-` / `aria-` attributes are the page's, `saved-` / `export-` ones the
    compiler's own, and a view transform has its own advisory
    (`validate_native_chart_view_transforms`)."""
    kind = native_chart_kind(node)
    if kind not in NATIVE_CHART_ATTRS:
        return []
    reads = native_chart_reads(node, kind)
    card = node.attrs.get("id") or node.attrs.get("source", "chart")
    spelled = node.attrs.get("type") or kind
    skipped = {"type", *VIEW_TRANSFORM_ATTRS}
    attrs = {a: v for a, v in node.attrs.items() if a not in skipped and not a.startswith(("saved-", "export-"))}
    advice = []
    for attr, meant in unread_attrs(attrs, reads, _CHART_NEAR_MISSES):
        detail = f"Card '{card}': a {spelled} chart does not read `{attr}`, so it does nothing."
        others = _kinds_reading(attr)
        if meant in reads:
            advice.append((attr, f"{detail} Did you mean `{meant}`?", "Rename it, or remove it."))
        elif attr in NATIVE_CHART_FACET_ATTRS.get(kind, ()):
            advice.append((attr, f"{detail} It orders the categories of a faceted {spelled} only.", "Remove it."))
        elif others:
            others += [f"faceted {k}" for k, facet_reads in NATIVE_CHART_FACET_ATTRS.items() if attr in facet_reads]
            readers = f"{', '.join(others[:-1])} and {others[-1]}" if len(others) > 1 else others[0]
            advice.append((attr, f"{detail} Only {readers} charts read it.", "Remove it, or change `type`."))
        else:
            advice.append((attr, detail, "Remove it."))
    return advice


# A KPI tile has no attribute check of its own, so it hears only of the words an author reaches
# for to define its metric: a tooltip or help text (a Tableau tile's light bulb), or a typo.
_KPI_DEFINITION_NEAR_MISSES = frozenset({"tooltip", "help"})


def kpi_definition_advice(node: DotNode) -> list[tuple[str, str, str]]:
    """`(attr, detail, hint)` for each attribute of a `<kpis>` strip or a `<kpi>` that was meant
    as a tile's `definition`. Advice, never a build error, as for a chart."""
    # A strip's tiles carry its id, so a tile is named by its column.
    card = node.attrs.get("id") or node.attrs.get("source", "kpi")
    if node.tag == "kpis":
        advice = [line for tile in node.children if tile.tag == "kpi" for line in kpi_definition_advice(tile)]
        if "definition" in node.attrs:
            detail = f"Card '{card}': a <kpis> strip does not read `definition`, so it does nothing."
            advice.append(("definition", detail, "Put it on the <kpi> whose metric it defines."))
        return advice
    if node.tag != "kpi":
        return []
    detail = "Card '{card}': the `{col}` KPI does not read `{attr}`, so it does nothing. Did you mean `definition`?"
    return [
        (attr, detail.format(card=card, col=node.attrs.get("col", ""), attr=attr), "Rename it, or remove it.")
        for attr in node.attrs
        if attr in _KPI_DEFINITION_NEAR_MISSES
        or (attr != "definition" and get_close_matches(attr, ["definition"], n=1, cutoff=0.8))
    ]


def native_card_kind(node: DotNode) -> str | None:
    """The card kind the frontend draws any card as. A `<kpis>` strip and a bare
    `<kpi>` are KPI cards by their tag; every other native card is a `<chart>`."""
    if node.tag in ("kpis", "kpi"):
        return "kpi"
    return native_chart_kind(node)


def native_chart_tooltip_columns(attrs: Mapping[str, Any]) -> list[str]:
    """The columns `tooltip-extra` names, without the reading each asked for:
    `units:integer, margin:percent` → `["units", "margin"]`."""
    return list(
        dict.fromkeys(c for c in (e.partition(":")[0].strip() for e in _csv_list(attrs.get("tooltip-extra"))) if c)
    )


def native_chart_alias_columns(attrs: Mapping[str, Any]) -> list[str]:
    """The columns a chart drawn natively from named columns reads, in the order
    it reads them. A treemap reads its path (or `series` and `x`), then its
    values. Every other kind reads the x (a pie's label), the series column when
    the rows are long, each value column of `y` (a pie's value), a scatter's
    `size` and `label`, a waterfall's `role`, the facet, an interval's bounds,
    then the columns `tooltip-extra` prints on hover. `bars` / `lines` / `right`
    / `dash-series` name series, not columns, so they add none.

    Empty unless every column is named, with `series` but no `y` the value
    column is inferred from the rows, and the alias contract is an exact set, so
    registering only some of them would refuse the one the chart still needs. A
    hover reading is one of the chart's own columns for the same reason its
    value is: a name the query stops emitting must fail the build rather than
    quietly leave the card a column short."""
    values = _csv_list(attrs.get("y"))
    if attrs.get("type") == "treemap":
        path = _csv_list(attrs.get("path")) or [column for column in (attrs.get("series"), attrs.get("x")) if column]
        return list(dict.fromkeys(path + values)) if path and values else []
    x = (attrs.get("x") or "").strip()
    if not x or not values:
        return []
    series = (attrs.get("series") or "").strip()
    extras = native_chart_tooltip_columns(attrs)
    observations = (
        [attrs[c] for c in ("size", "label") if attrs.get(c)] if attrs.get("type") in ("scatter", "bubble") else []
    )
    return list(
        dict.fromkeys(
            [x]
            + ([series] if series else [])
            + values
            + observations
            + ([attrs["role"]] if attrs.get("type") == "waterfall" and attrs.get("role") else [])
            + ([attrs["facet"]] if attrs.get("facet") else [])
            + ([attrs[c] for c in ("lower", "upper") if attrs.get(c)] if attrs.get("interval") else [])
            + extras
        )
    )


def is_frontend_drawn_chart(node: DotNode) -> bool:
    """A `<chart>` the frontend draws itself, no viz LLM, no Plotly figure.

    The single predicate for every site that used to spell this `type != "kpi"`,
    so each new native type lands everywhere at once."""
    return native_chart_kind(node) is not None


# Tags that reference a query by `source=`. `<markers>` is not a card, it is
# an annotation child, but it binds a query of its own, and a typo there is
# the same silent no-op on the same rule.
_SOURCE_TAGS = frozenset({"chart", "kpis", "kpi", "data-table", "if", "markers"})

# Number formats accepted by `<kpi fmt="...">`.
VALID_KPI_FORMATS = frozenset({"integer", "currency", "percent", "percent-ratio", "percent-unit", "decimal"})
# On a map chart, fmt declares the percent scale for the deterministic
# template. Bare "percent" is deliberately absent: it would reintroduce the
# magnitude heuristic the declarations exist to end.
VALID_MAP_CHART_FORMATS = frozenset({"percent-ratio", "percent-unit", "percent-points"})

# KPI tile density variants: `mini` packs 5-8 tiles per row (compact number,
# pure sparkline, detail moves to hover); `default` is the standard tile.
VALID_KPI_SIZES = frozenset({"default", "mini"})
VALID_CARD_STYLE = frozenset({"filled", "bordered", "transparent", "outline", "elevated", "flat"})
VALID_TITLE_SIZE = frozenset({"sm", "md", "lg"})

# Named theme presets (`<theme preset="editorial | executive | vivid | stark | mono"/>`).
# Explicit attributes on `<theme>` override the preset defaults.
THEME_PRESETS: dict[str, dict[str, Any]] = {
    "editorial": {
        "color": "#0F766E",
        "base": "stone",
        "space": 3,
        "style": "editorial",
        "radius": 0.5,
        "font": "Inter",
        "card_style": "outline",
    },
    "executive": {
        "color": "#1D4ED8",
        "base": "slate",
        "space": 4,
        "style": "executive",
        "radius": 0.5,
        "font": "IBM Plex Sans",
        "card_style": "elevated",
    },
    "vivid": {
        "color": "#7C3AED",
        "base": "zinc",
        "space": 3,
        "style": "modern",
        "radius": 0.75,
        "font": "Inter",
        "card_style": "outline",
    },
    "stark": {
        "color": "#111827",
        "base": "neutral",
        "space": 2,
        "style": "minimal",
        "radius": 0.25,
        "font": "Inter",
        "card_style": "flat",
    },
    "mono": {
        "color": "#059669",
        "base": "zinc",
        "space": 2,
        "style": "compact",
        "radius": 0.25,
        "font": "JetBrains Mono",
        "card_style": "outline",
    },
}

# KPI value color presets for `<kpi value-color="...">`. Default is foreground (near-black).
VALID_KPI_VALUE_COLORS = frozenset({"default", "primary", "muted"})


# ── Public API ────────────────────────────────────────────────────────


def _migrate_v1_in_memory(source: str) -> str:
    """Standalone v2 parser returns source unchanged."""
    return source


def _merge_workspace_defaults(config: DotConfig, defaults: DotConfig) -> None:
    """Merge shared workspace `<theme>`, `auto-cross-filter`, and `<filter>` definitions underneath an app's config.

    - App `<theme>` attributes override `_defaults.app` attributes field-by-field.
    - `auto_cross_filter` inherits from `_defaults.app` unless overridden by the app's `<meta name="auto-cross-filter">`.
    - File-level `<filter>` definitions from `_defaults.app` whose `name` is not already
      declared by the app are prepended and tagged `inherited=True`.
    """
    base_theme = defaults.theme
    app_theme = config.theme
    config.theme = DotTheme(
        preset=app_theme.preset if app_theme.preset is not None else base_theme.preset,
        color=app_theme.color if app_theme.color is not None else base_theme.color,
        space=app_theme.space if app_theme.space is not None else base_theme.space,
        style=app_theme.style if app_theme.style is not None else base_theme.style,
        radius=app_theme.radius if app_theme.radius is not None else base_theme.radius,
        base=app_theme.base if app_theme.base is not None else base_theme.base,
        font=app_theme.font if app_theme.font is not None else base_theme.font,
        card_style=app_theme.card_style if app_theme.card_style is not None else base_theme.card_style,
        title_size=app_theme.title_size if app_theme.title_size is not None else base_theme.title_size,
        inherit_org_brand=bool(app_theme.inherit_org_brand or base_theme.inherit_org_brand),
        ui={**base_theme.ui, **app_theme.ui},
        viz={**base_theme.viz, **app_theme.viz},
    )
    config.auto_cross_filter = defaults.auto_cross_filter

    if defaults.params:
        merged_params: dict[str, DotParam] = {}
        for key, pdef in defaults.params.items():
            if pdef.section is not None:
                continue
            if key not in config.params:
                merged_params[key] = pdef.model_copy(update={"inherited": True})
        merged_params.update(config.params)
        config.params = merged_params


def parse_dot_html(
    source: str,
    _migrated: bool = False,
    *,
    defaults: DotDocument | DotConfig | None = None,
    v1_migrator: Callable[[str], str] | None = None,
    enforce_viewer_defaults: bool = True,
    require_raw_sql_connection: bool = False,
    malloy_is_request: bool = False,
    ignore_meta_connection: bool = False,
    reject_action_trigger: bool = False,
    expand_theme_presets: bool = True,
) -> tuple[DotDocument, list[CompilationError]]:
    """Parse a `.app` string into a DotDocument + list of errors."""
    errors: list[CompilationError] = []
    for line_no, msg in find_unclosed_query_lines(source):
        errors.append(
            CompilationError(
                element="query",
                message=msg,
                start_line=line_no,
            )
        )
    masked_source, query_mask = mask_query_bodies(source)
    masked_source, md_mask = mask_markdown_bodies(masked_source)
    soup = BeautifulSoup(masked_source, "html.parser")

    title = _extract_title(soup)
    (
        owner,
        default_lead_table,
        auto_cross_filter,
        default_connection,
        default_model,
        refresh,
        description,
        category,
    ) = _extract_meta(soup)
    if ignore_meta_connection:
        default_connection = ""
    present_meta_names = {
        _tag_attr_str(m, "name").strip().lower() for m in soup.find_all("meta") if _tag_attr_str(m, "name").strip()
    }
    defaults_config: DotConfig | None = defaults.config if isinstance(defaults, DotDocument) else defaults
    if isinstance(defaults, DotDocument):
        if not ignore_meta_connection and "connection" not in present_meta_names and defaults.default_connection:
            default_connection = defaults.default_connection
        if "model" not in present_meta_names and defaults.default_model:
            default_model = defaults.default_model
        if "lead-table" not in present_meta_names and defaults.default_lead_table:
            default_lead_table = defaults.default_lead_table
        if "refresh" not in present_meta_names and defaults.refresh:
            refresh = defaults.refresh
        if not owner and not owner_meta_tags(soup) and defaults.owner:
            owner = defaults.owner

    config = DotConfig()
    _extract_theme(soup, config, errors, expand_theme_presets=expand_theme_presets)
    _validate_sections(soup, errors)
    _extract_filters(soup, config, errors, enforce_viewer_defaults=enforce_viewer_defaults)
    if defaults_config is not None:
        _merge_workspace_defaults(config, defaults_config)
    if auto_cross_filter is not None:
        config.auto_cross_filter = auto_cross_filter

    queries, query_names = _extract_queries(
        soup,
        default_lead_table,
        errors,
        query_mask,
        default_connection=default_connection,
        default_model=default_model,
        require_raw_sql_connection=require_raw_sql_connection,
        malloy_is_request=malloy_is_request,
        reject_action_trigger=reject_action_trigger,
    )

    body_tag = soup.find("body")
    body_node = _parse_node(body_tag, md_mask=md_mask) if body_tag else DotNode(tag="body")
    # Hoist <script>/<style>/<link> from <head> to the front of <body> so the
    # frontend's DotHtmlAsset (which only mounts body children) actually
    # injects them. Without this, an agent following standard HTML convention
    # (`<script src=...>` in head, `<script>library.init()</script>` in body)
    # loses the library and the inline init script throws.
    head_tag = soup.find("head")
    if head_tag:
        hoisted = []
        for child in head_tag.find_all(["script", "style", "link"], recursive=False):
            hoisted.append(_parse_node(child, f"hoisted/{len(hoisted)}", md_mask=md_mask))
        if hoisted:
            body_node.children = hoisted + body_node.children
    _propagate_kpi_source(body_node)

    _validate_card_sources(body_node, query_names, errors)
    _validate_on_demand_sources(body_node, {query.name for query in queries if query.on_demand}, errors)
    _validate_tables(body_node, errors)
    _validate_filter_bar_scopes(body_node, config.params, errors)
    _validate_filter_option_queries(config.params, query_names, errors)
    _validate_query_inputs(queries, query_names, errors)
    _validate_query_cycles(queries, errors)
    _validate_query_uses_skips(queries, config.params, errors)

    doc = DotDocument(
        title=title,
        description=description,
        category=category,
        owner=owner,
        default_connection=default_connection,
        default_lead_table=default_lead_table,
        default_model=default_model,
        refresh=refresh,
        config=config,
        queries=queries,
        body=body_node,
    )
    # A stale pre-cutover v1 source has no <query> tags (it used
    # <script data-dot-query>), so it parses to nothing. As a fallback — only
    # when the normal v2 parse produced no queries — migrate to v2 in-memory and
    # re-parse once, so a reopened old app renders instead of silently empty.
    # Sources the v2 parser already handles are never touched.
    if not doc.queries and not _migrated:
        migrated = v1_migrator(source) if v1_migrator is not None else _migrate_v1_in_memory(source)
        if migrated != source:
            return parse_dot_html(
                migrated,
                _migrated=True,
                defaults=defaults,
                v1_migrator=v1_migrator,
                enforce_viewer_defaults=enforce_viewer_defaults,
                require_raw_sql_connection=require_raw_sql_connection,
                malloy_is_request=malloy_is_request,
                ignore_meta_connection=ignore_meta_connection,
                reject_action_trigger=reject_action_trigger,
                expand_theme_presets=expand_theme_presets,
            )
    _derive_required_columns(doc)

    # Assign every card a unique id so card_ids can't collide downstream.
    from dot_apps.parser.app_precompile import resolve_card_ids

    _keep_tile_ids(doc.body)
    resolve_card_ids(doc)
    return doc, errors


def _keep_tile_ids(node: DotNode) -> None:
    """Keep the ``id`` an author wrote on a ``<kpi>`` as ``tile-id``: it names the tile to
    ``dot.tooltip``, its records drill. ``resolve_card_ids`` then gives the tile its card id,
    which for a tile on its strip's query is the strip's. Read here, from the source, because
    a later resolve cannot tell an id the author wrote from one it assigned. A ``tile-id``
    written in the source is dropped: ``id`` is the one way to name a tile."""
    if node.tag == "kpi":
        node.attrs.pop("tile-id", None)
        if node.attrs.get("id"):
            node.attrs["tile-id"] = node.attrs["id"]
    for child in node.children:
        _keep_tile_ids(child)


_THEME_ATTR_KEYS = ("color", "space", "style", "radius", "base", "font", "preset", "card-style", "title-size")
_THEME_KEY_ALIASES = {"card-style": "card_style", "title-size": "title_size"}


def _incoming_theme_value(theme: dict[str, Any], key: str) -> str | None:
    """Look up an incoming theme value, honoring the snake_case alias keys."""
    value = theme.get(key)
    if value is None and key in _THEME_KEY_ALIASES:
        value = theme.get(_THEME_KEY_ALIASES[key])
    return None if value is None else str(value)


def _theme_already_matches(theme_tag: Tag, theme: dict[str, Any]) -> bool:
    """True if the source's `<theme>` tag already has every incoming value.

    Lets `inject_theme` skip the BeautifulSoup re-serialize when the
    publish path forwards a theme dict that the source already encodes —
    a single mutated whitespace would otherwise flip the byte-equality
    check at the publish layer and trigger a wasted re-lint.
    """
    for key in _THEME_ATTR_KEYS:
        incoming = _incoming_theme_value(theme, key)
        if incoming is None:
            continue
        if theme_tag.get(key) != incoming:
            return False

    # `space` supersedes the legacy `style` presets — a tag still carrying
    # `style` alongside an incoming `space` needs the rewrite to drop it.
    if _incoming_theme_value(theme, "space") is not None and theme_tag.get("style") is not None:
        return False

    viz_incoming = theme.get("viz")
    if isinstance(viz_incoming, dict):
        import json as _json

        viz_child = theme_tag.find("viz")
        try:
            existing = _json.loads(viz_child.string) if viz_child and viz_child.string else {}
        except (ValueError, TypeError):
            existing = None
        if existing != viz_incoming:
            return False
    return True


def inject_theme(source: str, theme: dict[str, Any]) -> str:
    """Merge theme fields into the `<theme>` tag of a v2 `.app` source.

    Creates the tag in `<head>` if missing. Returns the modified source.
    If `<head>` is missing or the source isn't parseable, returns the
    original unchanged. Also returns the original unchanged when every
    incoming value already matches the source — so callers can compare
    `injected == source` to decide whether to re-process.
    """
    masked_source, mask = mask_query_bodies(source)
    soup = BeautifulSoup(masked_source, "html.parser")
    theme_tag = soup.find("theme")
    if isinstance(theme_tag, Tag) and _theme_already_matches(theme_tag, theme):
        return source

    if not isinstance(theme_tag, Tag):
        head = soup.find("head")
        if not head:
            return source
        theme_tag = soup.new_tag("theme")
        head.insert(0, theme_tag)

    for key in _THEME_ATTR_KEYS:
        value = _incoming_theme_value(theme, key)
        if value is not None:
            theme_tag[key] = value

    if _incoming_theme_value(theme, "space") is not None and theme_tag.get("style") is not None:
        del theme_tag["style"]

    # Viz settings (like colorPalette) are richer than attr strings — keep
    # them in a nested `<viz>` child as JSON-encoded text if set.
    if "viz" in theme and isinstance(theme["viz"], dict):
        import json as _json

        viz_child = theme_tag.find("viz")
        if viz_child is None:
            viz_child = soup.new_tag("viz")
            theme_tag.append(viz_child)
        viz_child.string = _json.dumps(theme["viz"])

    return restore_query_bodies(mask, str(soup), "inject_theme")


def set_owner_meta(source: str, owner: str) -> str:
    """Leave `source` with exactly one owner meta, naming `owner`.

    Every tag `claimed_owner` reads is rewritten: the first becomes
    `<meta name="owner" content=owner>` and the rest are removed, so the result
    reads back as `owner` whichever tag a reader looked at. An empty `owner`
    removes them all: that's how an ownerless app stays ownerless when a write
    arrives claiming one. Idempotent, so re-stamping never churns the source digest.
    """
    masked_source, mask = mask_query_bodies(source)
    soup = BeautifulSoup(masked_source, "html.parser")
    tags = owner_meta_tags(soup)
    if owner and len(tags) == 1 and owner_from_meta_tags(tags) == normalize_owner(owner):
        return source
    if not tags:
        head = soup.find("head")
        if not owner or not head:
            return source
        head.insert(0, soup.new_tag("meta", attrs={"name": "owner", "content": owner}))
        return restore_query_bodies(mask, str(soup), "set_owner_meta")
    first, *rest = tags
    for tag in rest:
        tag.decompose()
    if owner:
        first.attrs = {"name": "owner", "content": owner}
    else:
        first.decompose()
    return restore_query_bodies(mask, str(soup), "set_owner_meta")


CARD_TAG_NAMES = ("chart", "data-table", "kpis", "kpi")


def iter_card_ids(tags: Iterable) -> Iterator[tuple[Any, str]]:
    """Each card among `tags` (in document order) with the id the build gives it.

    Replays the build pipeline's id resolution over raw source tags, so a match
    agrees with what the parser/compiler call the card. A tag is anything with a
    `name`, a `parent` and a `get(attr)`: a soup `Tag`, or the span tree of
    `app_layout_edit`.
    """
    from dot_apps.parser.app_precompile import next_unique_card_id

    used: set[str] = set()
    for tag in tags:
        base = card_base(tag)
        if base is not None:
            yield tag, next_unique_card_id(base, used)


def card_base(tag: Any) -> str | None:
    """The id a card asks for before duplicates are numbered (`m`, `m-2`), or None when
    `tag` is no card of its own (a tile on its strip's query is part of the strip)."""
    from dot_apps.parser.app_precompile import kpi_tile_owns_card

    if tag.name not in CARD_TAG_NAMES:
        return None
    parent = tag.parent
    if tag.name == "kpi" and parent is not None and parent.name == "kpis":
        return tag.get("source") if kpi_tile_owns_card(tag.get("source"), parent.get("source")) else None
    return tag.get("id") or tag.get("source") or tag.name


def find_card_tag(soup: BeautifulSoup, card_id: str) -> Tag | None:
    """Find the source tag whose resolved card id equals `card_id`."""
    return next((tag for tag, resolved in iter_card_ids(soup.find_all(CARD_TAG_NAMES)) if resolved == card_id), None)


# The fold marker a chart edit leaves in the card's `request` attr. It is the
# durable ownership signal: artifact roots are per-build, so a stored spec dies
# with its build, but the request survives every rebuild — consumers (the map
# template's ownership gate) treat its presence as "a user shaped this card".
CHART_EDIT_MARKER = " Edit: "


def has_chart_edit_marker(request: str) -> bool:
    """True when `request` carries a folded chart edit.

    `inject_card_request` strips the composed attr, so a card that had no
    prior request/text stores the marker with its leading space eaten
    ("Edit: ..."). Ownership consumers must check through here — a raw
    substring test misses exactly those cards.
    """
    req = request or ""
    return CHART_EDIT_MARKER in req or req.startswith(CHART_EDIT_MARKER.lstrip())


def inject_card_request(source: str, card_id: str, modification: str) -> str | None:
    """Append a user edit to a chart card's `request` attr; None if no
    such chart.

    `request` is the card's durable spec (feeds the compile LLM, keys
    `chart_spec_signature`), so folding the edit in here is what makes it
    survive rebuilds. Also pins the resolved `id` so later edits match it.
    """
    masked_source, mask = mask_query_bodies(source)
    soup = BeautifulSoup(masked_source, "html.parser")
    tag = find_card_tag(soup, card_id)
    if tag is None or tag.name != "chart":
        return None
    # The compiler reads `attrs.request or card.text` — fold the text form
    # in too, or the new attr would shadow the original instructions.
    existing = _tag_attr_str(tag, "request").strip() or tag.get_text(strip=True)
    tag["request"] = f"{existing}{CHART_EDIT_MARKER}{modification.strip()}".strip()
    tag["id"] = card_id
    return restore_query_bodies(mask, str(soup), "inject_card_request")


# ── Sections ─────────────────────────────────────────────────────────


def _tag_attr(tag: Tag, name: str) -> str | None:
    val = tag.get(name)
    if val is None:
        return None
    if isinstance(val, list):
        return " ".join(str(v) for v in val)
    return str(val)


def _tag_attr_str(tag: Tag, name: str, default: str = "") -> str:
    val = _tag_attr(tag, name)
    return default if val is None else val


def _has_scope_marker(tag: Tag) -> bool:
    return _tag_attr_str(tag, "scope").strip().lower() == _SECTION_SCOPE_MARKER


def _is_scope_section(tag: Tag) -> bool:
    sid = _tag_attr_str(tag, "id").strip()
    return bool(_has_scope_marker(tag) and sid and _NAME_RE.match(sid))


def _scope_section_of(tag: Tag) -> str | None:
    """Id of the nearest enclosing scope section, or None for file level."""
    parent = tag.find_parent("section")
    while parent is not None:
        if _is_scope_section(parent):
            return _tag_attr_str(parent, "id").strip()
        parent = parent.find_parent("section")
    return None


def _validate_sections(soup: BeautifulSoup, errors: list[CompilationError]) -> None:
    seen: set[str] = set()
    for sec in soup.find_all("section"):
        if not _has_scope_marker(sec):
            continue
        sid = _tag_attr_str(sec, "id").strip()
        line = getattr(sec, "sourceline", None)

        if not (sid and _NAME_RE.match(sid)):
            errors.append(
                CompilationError(
                    element=f'section[id="{sid}"]' if sid else "section",
                    attr="id",
                    message=(
                        '<section scope="filters"> needs a valid `id` — it names the filter scope. '
                        "Start with a letter; letters, digits, '_' and '-' only."
                    ),
                    start_line=line,
                )
            )
            continue

        if sid in seen:
            errors.append(
                CompilationError(
                    element=f'section[id="{sid}"]',
                    message=f"Duplicate section id '{sid}'",
                    start_line=line,
                )
            )
            continue
        seen.add(sid)
        if _scope_section_of(sec) is not None:
            errors.append(
                CompilationError(
                    element=f'section[id="{sid}"]',
                    message=f"Section '{sid}' is nested inside another filter section — filter scopes cannot nest",
                    start_line=line,
                )
            )

    # A layout <section> reusing a scope section's id would be rebound by the
    # renderer's scoped projection — reject the collision at compile time so
    # an unmarked section can never half-join a scope it didn't opt into.
    for sec in soup.find_all("section"):
        if _has_scope_marker(sec):
            continue
        sid = _tag_attr_str(sec, "id").strip()
        if sid in seen:
            errors.append(
                CompilationError(
                    element=f'section[id="{sid}"]',
                    attr="id",
                    message=(
                        f"Section id '{sid}' is already the id of a <section scope=\"filters\"> — "
                        "give this layout section a different id."
                    ),
                    start_line=getattr(sec, "sourceline", None),
                )
            )


# ── Extractors ────────────────────────────────────────────────────────


def _extract_title(soup: BeautifulSoup) -> str:
    title_tag = soup.find("title")
    return title_tag.get_text(strip=True) if title_tag else ""


def _extract_meta(soup: BeautifulSoup) -> tuple[str, str, bool | None, str, str, str, str, str]:
    default_lead_table = ""
    default_connection = ""
    default_model = ""
    refresh = ""
    description = ""
    category = ""
    auto_cross_filter: bool | None = None
    owner = owner_from_meta_tags(owner_meta_tags(soup))
    for meta in soup.find_all("meta"):
        name = _tag_attr_str(meta, "name").strip().lower()
        content = _tag_attr_str(meta, "content").strip()
        if name == "lead-table":
            default_lead_table = content
        elif name == "connection":
            default_connection = content
        elif name == "model":
            default_model = content
        elif name == "refresh":
            refresh = content
        elif name == "description":
            description = content
        elif name == "category":
            category = content
        elif name == "auto-cross-filter":
            auto_cross_filter = _bool_attr(content)
    return (
        owner,
        default_lead_table,
        auto_cross_filter,
        default_connection,
        default_model,
        refresh,
        description,
        category,
    )


def _extract_theme(
    soup: BeautifulSoup,
    config: DotConfig,
    errors: list[CompilationError],
    *,
    expand_theme_presets: bool = True,
) -> None:
    """Parse the `<theme>` tag (if present) into `config.theme`."""
    theme_tag = soup.find("theme")
    if not theme_tag:
        return
    theme_line = getattr(theme_tag, "sourceline", None)

    preset_raw = _tag_attr(theme_tag, "preset")
    preset_key = preset_raw.strip().lower() if preset_raw and preset_raw.strip() else None
    preset_defaults: dict[str, Any] = {}
    if expand_theme_presets and preset_key is not None:
        if preset_key in THEME_PRESETS:
            preset_defaults = THEME_PRESETS[preset_key]
        else:
            matches = get_close_matches(preset_key, sorted(THEME_PRESETS), n=1, cutoff=0.5)
            suggestion = matches[0] if matches else None
            did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
            errors.append(
                CompilationError(
                    element="theme",
                    attr="preset",
                    message=(
                        f"unknown theme preset '{preset_raw}', valid: {', '.join(sorted(THEME_PRESETS))}.{did_you_mean}"
                    ),
                    start_line=theme_line,
                    code="ERR-THEME-PRESET",
                    suggestion=suggestion,
                    fix=(
                        f'Change preset="{preset_raw}" to preset="{suggestion}".'
                        if suggestion
                        else f"Use one of: {', '.join(sorted(THEME_PRESETS))}."
                    ),
                )
            )

    radius_raw = _tag_attr(theme_tag, "radius")
    try:
        radius = float(radius_raw) if radius_raw is not None else None
    except (ValueError, TypeError):
        radius = None

    space_raw = _tag_attr(theme_tag, "space")
    space = None
    if space_raw is not None:
        try:
            space = int(space_raw)
        except (ValueError, TypeError):
            space = None
        if space is None or not 1 <= space <= 5:
            errors.append(
                CompilationError(
                    element="theme",
                    attr="space",
                    message=f"invalid space '{space_raw}', valid: 1 (compact) to 5 (airy)",
                    start_line=theme_line,
                )
            )
            space = None

    # Richer theme settings (e.g. `colorPalette`) live in a nested `<viz>`
    # JSON child because attribute strings can't represent arrays cleanly —
    # see `inject_theme` (same file) for the writer side. Without parsing
    # this back, the color palette the user picks in the theme editor
    # round-trips through the source but never reaches the render path:
    # `doc.config.theme.viz` stays `{}` and charts fall back to the default
    # palette every time the app reloads.
    import json as _json
    from typing import Any as _Any

    viz: dict[str, _Any] = {}
    viz_tag = theme_tag.find("viz")
    if viz_tag is not None:
        viz_text = viz_tag.get_text(strip=True)
        if viz_text:
            try:
                parsed = _json.loads(viz_text)
                if isinstance(parsed, dict):
                    viz = parsed
            except _json.JSONDecodeError:
                # Malformed viz JSON isn't fatal — chart rendering has its
                # own fallback chain (org palette → default). Surface a log
                # and keep going rather than 500 the whole app.
                pass
    # `viz.text` is the chart text level, and it has `space`'s exact shape: 1
    # to 5, the rest of the block free-form. Left unchecked it was the one
    # theme setting with no build-time message, `<viz>{"text": 9}</viz>`
    # compiled green and `resolveTextLevel` quietly answered 3, so an LLM
    # writing the theme block never learned its setting did nothing.
    if "text" in viz:
        level = viz["text"]
        if not isinstance(level, int) or isinstance(level, bool) or not 1 <= level <= 5:
            errors.append(
                CompilationError(
                    element="theme",
                    attr="viz",
                    message=f"invalid viz text {level!r}, valid: 1 (fine) to 5 (presentation)",
                    start_line=theme_line,
                )
            )
            viz.pop("text")

    card_style = _tag_attr(theme_tag, "card-style")
    if card_style and card_style not in VALID_CARD_STYLE:
        errors.append(
            CompilationError(
                element="theme",
                attr="card-style",
                message=(f"unknown card-style '{card_style}', valid: {', '.join(sorted(VALID_CARD_STYLE))}"),
                start_line=theme_line,
            )
        )
        card_style = None

    title_size = _tag_attr(theme_tag, "title-size")
    if title_size and title_size not in VALID_TITLE_SIZE:
        errors.append(
            CompilationError(
                element="theme",
                attr="title-size",
                message=(f"unknown title-size '{title_size}', valid: {', '.join(sorted(VALID_TITLE_SIZE))}"),
                start_line=theme_line,
            )
        )
        title_size = None

    config.theme = DotTheme(
        preset=(preset_key if preset_key in THEME_PRESETS else preset_raw) if expand_theme_presets else preset_raw,
        color=_tag_attr(theme_tag, "color") or preset_defaults.get("color"),
        space=space if space is not None else (preset_defaults.get("space") if space_raw is None else None),
        style=_tag_attr(theme_tag, "style") or preset_defaults.get("style"),
        radius=radius if radius is not None else (preset_defaults.get("radius") if radius_raw is None else None),
        base=_tag_attr(theme_tag, "base") or preset_defaults.get("base"),
        font=_tag_attr(theme_tag, "font") or preset_defaults.get("font"),
        card_style=card_style or preset_defaults.get("card_style"),
        title_size=title_size,
        inherit_org_brand=_bool_attr(_tag_attr(theme_tag, "inherit-org-brand")),
        viz=viz,
    )


def _extract_filters(
    soup: BeautifulSoup,
    config: DotConfig,
    errors: list[CompilationError],
    *,
    enforce_viewer_defaults: bool = True,
) -> None:
    """Parse every `<filter>` tag in `<head>` into `config.params`."""
    for filt in soup.find_all("filter"):
        name = _tag_attr(filt, "name")
        if not name:
            errors.append(
                CompilationError(
                    element="filter",
                    message="<filter> missing required `name` attribute",
                    start_line=getattr(filt, "sourceline", None),
                )
            )
            continue

        if not _NAME_RE.match(name):
            errors.append(
                CompilationError(
                    element=f'filter[name="{name}"]',
                    attr="name",
                    message=(
                        f"<filter> name '{name}' is invalid. Start with a letter or '_'; letters, digits, "
                        "'_' and '-' only — no dots or spaces. Use `label=` for display text."
                    ),
                    start_line=getattr(filt, "sourceline", None),
                )
            )
            continue

        raw_type = _tag_attr_str(filt, "type", "text")
        canonical_type = _V2_FILTER_TYPES.get(raw_type)
        if canonical_type is None:
            errors.append(
                CompilationError(
                    element=f'filter[name="{name}"]',
                    attr="type",
                    message=(
                        f"<filter name=\"{name}\"> has unknown type '{raw_type}'. "
                        f"Valid: {', '.join(sorted(_V2_FILTER_TYPES))}"
                    ),
                    start_line=getattr(filt, "sourceline", None),
                )
            )
            continue

        levels = None
        if canonical_type == "tree":
            levels, tree_error = _tree_levels(filt)
            if tree_error:
                errors.append(
                    CompilationError(
                        element=f'filter[name="{name}"]',
                        attr="levels",
                        message=tree_error,
                        start_line=getattr(filt, "sourceline", None),
                    )
                )
                continue

        section = _scope_section_of(filt)
        key = f"{section}.{name}" if section else name
        if key in config.params:
            errors.append(
                CompilationError(
                    element=f'filter[name="{name}"]',
                    message=f"Duplicate filter name '{name}'",
                    start_line=getattr(filt, "sourceline", None),
                )
            )
            continue

        # `default="${user_email}"` / `default="${attr.region}"` bind the filter to
        # whoever is looking at the dashboard. The token is kept verbatim here and
        # resolved per viewer at render time (app_viewer_scope) — baking a value in
        # at parse time would hand one person's value to every later reader.
        raw_default = _tag_attr(filt, "default")
        default_token = viewer_token(raw_default)
        if default_token:
            type_error = viewer_default_type_error(canonical_type, default_token)
            if type_error:
                errors.append(
                    CompilationError(
                        element=f'filter[name="{name}"]',
                        attr="default",
                        message=type_error,
                        start_line=getattr(filt, "sourceline", None),
                    )
                )
                continue
            default = str(raw_default).strip()
        elif looks_like_viewer_token(raw_default):
            # A near-miss would otherwise become a literal filter value that
            # matches no row, and read as "there is no data" rather than "typo".
            errors.append(
                CompilationError(
                    element=f'filter[name="{name}"]',
                    attr="default",
                    message=(
                        f'<filter name="{name}"> has default "{raw_default}", which looks like a '
                        "viewer token but isn't one. Use ${user_email} or ${attr.<name>}, "
                        "or remove the ${...} to use it as a literal value."
                    ),
                    start_line=getattr(filt, "sourceline", None),
                )
            )
            continue
        else:
            default = _coerce_filter_default(canonical_type, raw_default)
        required = filt.has_attr("required") and (filt.get("required") == "" or _bool_attr(filt.get("required")))
        if required and default is None:
            errors.append(
                CompilationError(
                    element=f'filter[name="{name}"]',
                    attr="default",
                    message=f'<filter name="{name}" required="true"> needs a default value.',
                    start_line=getattr(filt, "sourceline", None),
                )
            )
            continue
        # `scope="view"` makes the control client-side (drives chart display,
        # never re-queries; see DotParam).
        scope = _tag_attr_str(filt, "scope", "data").strip().lower() or "data"
        if scope not in ("data", "view"):
            scope = "data"
        if (
            canonical_type == "toggle"
            and default is False
            and _tag_attr(filt, "column")
            and not required
            and scope == "data"
        ):
            # A column toggle threads as `($p IS NULL OR col = $p)`, where FALSE keeps only the false
            # rows under an off chip. Off by default is unset. A view control never reaches
            # SQL, so it keeps the FALSE its scripts read.
            default = None
        options, options_query, options_column = _resolve_filter_options(filt)

        # Widget chrome (segmented/slider/pills) is orthogonal to the canonical
        # value type used for SQL threading. `type="segmented"` is sugar; an
        # explicit `widget=` overrides.
        widget = raw_type if raw_type in _WIDGET_SUGAR_TYPES else _tag_attr(filt, "widget")

        # View values are keyed by bare name app-wide, so two sections' same-named
        # view controls would silently share one value — reject at compile time.
        if scope == "view" and section:
            errors.append(
                CompilationError(
                    element=f'filter[name="{name}"]',
                    attr="scope",
                    message=(
                        f'<filter name="{name}" scope="view"> sits inside <section id="{section}"> — '
                        "view controls are app-global. Declare it at file level."
                    ),
                    start_line=getattr(filt, "sourceline", None),
                )
            )
            continue

        # Relative-date filters render a fixed preset dropdown. Bake the
        # canonical {value, label} presets into `options` so the frontend list
        # can't drift from the backend resolver. When the author restricts the
        # list to a subset (e.g. `options="last_30_days,last_90_days"`),
        # normalize each raw key to its canonical {value, label} so the chip
        # shows "Last 30 days", not the underscore key.
        if canonical_type == "relative_date" and options_query is None:
            from dot_apps.params.rewrite import _RELATIVE_DATE_LABELS, relative_date_presets

            if options is None:
                options = relative_date_presets()
            else:
                options = [
                    opt if isinstance(opt, dict) else {"value": opt, "label": _RELATIVE_DATE_LABELS.get(opt, opt)}
                    for opt in options
                ]

        editable_attr = filt.get("editable")
        is_editable = editable_attr is not None and (editable_attr == "" or _bool_attr(editable_attr))
        locked_attr = filt.get("locked")
        is_locked = locked_attr is not None and (locked_attr == "" or _bool_attr(locked_attr))
        enforced = is_locked or (enforce_viewer_defaults and bool(default_token) and not is_editable)

        config.params[key] = DotParam(
            name=name,
            section=section,
            type=canonical_type,
            default=default,
            required=required,
            label=_tag_attr(filt, "label"),
            placeholder=_tag_attr(filt, "placeholder"),
            options=options,
            options_query=options_query,
            options_column=options_column,
            column=_tag_attr(filt, "column"),
            lead_table=_tag_attr(filt, "lead-table"),
            table=_tag_attr(filt, "table"),
            model=_tag_attr(filt, "model"),
            source=_tag_attr(filt, "source"),
            connection=_tag_attr(filt, "connection"),
            accept=_tag_attr(filt, "accept"),
            enforced=enforced,
            editable=is_editable,
            widget=widget,
            scope=scope,
            disabled_when=_tag_attr(filt, "disabled-when"),
            min=_coerce_num(_tag_attr(filt, "min")),
            max=_coerce_num(_tag_attr(filt, "max")),
            step=_coerce_num(_tag_attr(filt, "step")),
            levels=levels,
        )


def _tree_levels(filt: Tag) -> tuple[list[str] | None, str | None]:
    """The `levels=` of a `type="tree"` filter, or the error that explains what it needs."""
    name = _tag_attr(filt, "name")
    raw = _tag_attr_str(filt, "levels")
    levels = [level.strip() for level in raw.split(",") if level.strip()]
    if not levels:
        hint = f' (it has column="{_tag_attr(filt, "column")}")' if _tag_attr(filt, "column") else ""
        return None, (
            f'<filter name="{name}" type="tree"> needs levels="LEVEL_1, LEVEL_2, ...": the hierarchy\'s '
            f"columns on its lead-table, outermost first{hint}."
        )
    if len(levels) > 16:
        return None, f'<filter name="{name}" type="tree"> supports at most 16 levels; got {len(levels)}.'
    unsafe = [level for level in levels if not is_valid_identifier(level)]
    if unsafe:
        return (
            None,
            f'<filter name="{name}" type="tree"> levels must be plain column names; {", ".join(unsafe)} is not.',
        )
    if len({level.lower() for level in levels}) < len(levels):
        return None, f'<filter name="{name}" type="tree"> names a level twice in levels="{raw}".'
    if _tag_attr(filt, "default"):
        return None, (
            f'<filter name="{name}" type="tree"> starts on every row and takes no default. '
            "Remove default=; a viewer narrows it from there."
        )
    if _tag_attr_str(filt, "scope").strip().lower() == "view":
        return None, f'<filter name="{name}" type="tree"> filters rows in SQL, so it cannot be scope="view".'
    if _tag_attr(filt, "options"):
        return None, (
            f'<filter name="{name}" type="tree"> reads its tree from lead-table= (or an options-query= '
            "returning one column per level), not from options=."
        )
    return levels, None


_MALLOY_LITERAL_RE = re.compile(
    r"^\s*(?://[^\n]*\n|--[^\n]*\n|/\*[\s\S]*?\*/\s*)*(?:import\s|source:|run:|query:|sql:)",
    re.IGNORECASE,
)


def _extract_queries(
    soup: BeautifulSoup,
    default_lead_table: str,
    errors: list[CompilationError],
    mask: QueryBodyMask,
    *,
    default_connection: str = "",
    default_model: str = "",
    require_raw_sql_connection: bool = False,
    malloy_is_request: bool = False,
    reject_action_trigger: bool = False,
) -> tuple[list[DotQuery], set[str]]:
    """Parse every `<query>` tag into `DotQuery` objects."""
    queries: list[DotQuery] = []
    query_names: set[str] = set()
    for q in soup.find_all("query"):
        name = _tag_attr(q, "name")
        if not name:
            errors.append(
                CompilationError(
                    element="query",
                    message="<query> missing required `name` attribute",
                    start_line=getattr(q, "sourceline", None),
                )
            )
            continue

        if not _NAME_RE.match(name):
            errors.append(
                CompilationError(
                    element=f'query[name="{name}"]',
                    attr="name",
                    message=(
                        f"<query> name '{name}' is invalid. Start with a letter or '_'; letters, digits, "
                        "'_' and '-' only — no dots or spaces."
                    ),
                    start_line=getattr(q, "sourceline", None),
                )
            )
            continue

        raw_type = _tag_attr_str(q, "type", "sql")
        canonical_kind = _V2_QUERY_TYPES.get(raw_type)
        if canonical_kind is None:
            errors.append(
                CompilationError(
                    element=f'query[name="{name}"]',
                    attr="type",
                    message=(
                        f"<query name=\"{name}\"> has unknown type '{raw_type}'. "
                        f"Valid: {', '.join(sorted(_V2_QUERY_TYPES))}"
                    ),
                    start_line=getattr(q, "sourceline", None),
                )
            )
            continue

        if name in query_names:
            errors.append(
                CompilationError(
                    element=f'query[name="{name}"]',
                    message=f"Duplicate query name '{name}'",
                    start_line=getattr(q, "sourceline", None),
                )
            )
            continue
        query_names.add(name)

        src = _tag_attr_str(q, "src").strip() or None
        body = _query_body(q, name, canonical_kind, errors, mask, src=src)
        explicit_lead = _tag_attr(q, "lead-table")
        # Distinguish "attr absent" (None) from "attr present and empty"
        # (""). Empty-string is an intentional opt-out of the file
        # default; None means "inherit from <meta name='lead-table'>".
        if explicit_lead is not None:
            lead_table = explicit_lead or None
        elif default_lead_table:
            lead_table = default_lead_table
        else:
            lead_table = None
        connection = _tag_attr(q, "connection") or default_connection or None
        model = _tag_attr(q, "model") or (default_model if canonical_kind == "malloy" else None) or None
        source_attr = _tag_attr(q, "source") or None
        trigger = _tag_attr_str(q, "trigger").strip().lower() or None
        inputs = _csv_list(_tag_attr(q, "inputs"))
        uses = _csv_list(_tag_attr(q, "uses"))
        skips = _csv_list(_tag_attr(q, "skips"))
        lazy_attr = q.get("on-demand")
        on_demand = (lazy_attr is not None and str(lazy_attr).lower() in {"", "true"}) or trigger == "action"
        if lazy_attr is not None and str(lazy_attr).lower() not in {"", "true", "false"}:
            errors.append(
                CompilationError(
                    element=f'query[name="{name}"]',
                    attr="on-demand",
                    message="on-demand must be true or false",
                    start_line=getattr(q, "sourceline", None),
                )
            )
        allow_trunc_attr = q.get("allow-truncated")
        allow_truncated = allow_trunc_attr is not None and str(allow_trunc_attr).strip().lower() in {"", "true"}
        if allow_trunc_attr is not None and str(allow_trunc_attr).strip().lower() not in {"", "true", "false"}:
            errors.append(
                CompilationError(
                    element=f'query[name="{name}"]',
                    attr="allow-truncated",
                    message="allow-truncated must be true or false",
                    start_line=getattr(q, "sourceline", None),
                )
            )

        # Compatibility rule for `type="malloy"`: literal Malloy syntax (`run:`,
        # `query:`, `source:`, `import`) or explicit `model=` or external `src=`
        # runs directly as kind="malloy"; NL prose with `lead-table=` (Dot Cloud
        # authored) stays `sql_request` so sibling `.app.lock` templates execute cleanly.
        if (
            canonical_kind == "malloy"
            and raw_type == "malloy"
            and (
                malloy_is_request
                or (
                    not src
                    and (
                        _tag_attr(q, "request")
                        or (not model and not _MALLOY_LITERAL_RE.match(body or "") and lead_table)
                    )
                )
            )
        ):
            canonical_kind = "sql_request"

        # Kind-specific validation.
        if reject_action_trigger and trigger == "action":
            on_demand = True
            errors.append(
                CompilationError(
                    element=f'query[name="{name}"]',
                    attr="trigger",
                    message=f"Query '{name}' uses trigger=\"action\", which is not supported in this runtime.",
                    start_line=getattr(q, "sourceline", None),
                )
            )
        if canonical_kind in _REQUEST_FORM_KINDS and not lead_table:
            errors.append(
                CompilationError(
                    element=f'query[name="{name}"]',
                    attr="lead-table",
                    message=(
                        f"Request-form query '{name}' needs a lead-table — set "
                        "`lead-table=` on the tag, or a file-level "
                        '`<meta name="lead-table" content="...">` default.'
                    ),
                    start_line=getattr(q, "sourceline", None),
                )
            )
        if require_raw_sql_connection and canonical_kind == "sql" and not connection and not lead_table:
            # raw-sql has no lead-table hint to derive a connection from.
            errors.append(
                CompilationError(
                    element=f'query[name="{name}"]',
                    attr="connection",
                    message=(
                        f"Raw-SQL query '{name}' needs either `connection=` or "
                        "`lead-table=` (for catalog-derived connection)"
                    ),
                    start_line=getattr(q, "sourceline", None),
                )
            )

        start_line = getattr(q, "sourceline", None)
        body_start_line = start_line
        if start_line is not None and not q.get("request"):
            parsed_text = str(q.string if q.string is not None else (q.get_text() or ""))
            authored = mask.authored(parsed_text)
            raw_body = parsed_text if authored is None else authored
            # Opening tag itself can span multiple lines (`<query\n name="x"\n>`)
            open_tag_prefix = str(q).split(">", 1)[0]
            open_newlines = open_tag_prefix.count("\n")
            first_non_ws = len(raw_body) - len(raw_body.lstrip())
            leading_newlines = raw_body[:first_non_ws].count("\n")
            body_start_line = start_line + open_newlines + leading_newlines
        end_line: int | None = None
        if start_line is not None:
            rendered = str(q)
            end_line = start_line + rendered.count("\n")

        queries.append(
            DotQuery(
                name=name,
                on_demand=on_demand,
                kind=canonical_kind,
                declared_query_type=_DECLARED_QUERY_TYPES.get(raw_type),
                body=body,
                src=src,
                # `params` is populated by the compiler at materialize time from
                # file-level filters + per-query `uses`/`skips`. Parser emits [].
                params=[],
                inputs=inputs,
                connection=connection,
                model=model,
                source=source_attr,
                trigger=trigger,
                allow_truncated=allow_truncated,
                raw_type=raw_type,
                lead_table=lead_table,
                uses=uses,
                skips=skips,
                section=_scope_section_of(q),
                start_line=start_line,
                body_start_line=body_start_line,
                end_line=end_line,
            )
        )
    return queries, query_names


def _query_body(
    q: Tag,
    name: str,
    kind: str,
    errors: list[CompilationError],
    mask: QueryBodyMask,
    *,
    src: str | None = None,
) -> str:
    """Return the prose/code body of a `<query>` tag.

    Prose queries can carry the body as either the tag's text content OR a
    `request=` attribute. External reusable queries carry `src="path/to/file"`
    and an empty inline body; specifying both `src=` and inline content is an error.
    """
    request_attr = _tag_attr(q, "request")
    parsed_text = str(q.string if q.string is not None else (q.get_text() or ""))
    authored = mask.authored(parsed_text)
    text = parsed_text if authored is None else authored
    content_text = authored_python(text) if kind == "python" else authored_text(text)
    if src:
        if content_text or request_attr:
            errors.append(
                CompilationError(
                    element=f'query[name="{name}"]',
                    attr="src",
                    message=(
                        f"query '{name}' specifies both `src=\"{src}\"` and an inline body; "
                        'use either `src="..."` or an inline body, not both.'
                    ),
                    start_line=getattr(q, "sourceline", None),
                    code="ERR-QUERY-SRC",
                    fix="Remove the inline query body or remove the `src` attribute.",
                )
            )
        return ""
    if request_attr and content_text:
        errors.append(
            CompilationError(
                element=f'query[name="{name}"]',
                message=(
                    f"query '{name}' has both `request=` and text content; "
                    "`request=` wins. Remove one to silence this warning."
                ),
                start_line=getattr(q, "sourceline", None),
            )
        )
        return request_attr.strip()
    if request_attr:
        return request_attr.strip()
    return content_text


def _resolve_filter_options(
    filt: Tag,
) -> tuple[list[str] | None, str | None, str | None]:
    """Pick the filter's option source.

    Precedence:
      1. `options-query="q"` — named query, stored as `options_query`.
      2. `options="a, b, c"` (CSV, 2+ items) — literal list.
      3. `options="col"` (single token) — column name, compiler auto-
         synthesizes ``SELECT DISTINCT col FROM <lead-table>`` at
         materialize time. Returned as the third tuple element.
      4. Omitted — type-driven (date-range needs no options) or compiler
         falls back to the filter's `column=` for select/multi-select.
    """
    oq = _tag_attr(filt, "options-query")
    if oq:
        return (None, oq.strip(), None)
    raw = _tag_attr(filt, "options")
    if raw is None:
        return (None, None, None)
    if "," in raw:
        items = [v.strip() for v in raw.split(",") if v.strip()]
        return (items, None, None)
    token = raw.strip()
    if not token:
        return (None, None, None)
    return (None, None, token)


def _coerce_num(raw: str | None) -> int | float | None:
    """Parse a numeric filter attr (min/max/step) to int or float, else None."""
    if raw is None or str(raw).strip() == "":
        return None
    try:
        f = float(raw)
        return int(f) if f.is_integer() else f
    except (TypeError, ValueError):
        return None


def _coerce_filter_default(canonical_type: str, raw: str | None) -> Any:
    """Coerce a filter default from string-attr form to its canonical type.

    Date-range accepts `"start..end"` shorthand. Toggle accepts truthy
    strings. Numbers parse with int/float. Anything else passes through.
    """
    if raw is None:
        return None
    raw = raw.strip()
    if not raw:
        return None
    if canonical_type == "date_range":
        if ".." in raw:
            start, end = raw.split("..", 1)
            return {"start": start.strip(), "end": end.strip()}
        return raw
    if canonical_type == "toggle":
        return raw.lower() in ("true", "1", "yes", "on")
    if canonical_type == "number":
        try:
            return float(raw) if "." in raw else int(raw)
        except ValueError:
            return raw
    if canonical_type in ("multi_select", "searchable_multi_select"):
        # CSV shorthand: default="a,b" → ["a", "b"] so it binds as
        # IN ('a', 'b'), not the single literal IN ('a,b') (matches nothing).
        return [v.strip() for v in raw.split(",") if v.strip()]
    return raw


def _parse_node(element: Tag, path: str = "body", *, md_mask: QueryBodyMask | None = None) -> DotNode:
    """Recursively parse a body element into a DotNode tree.

    Declarations (`<theme>`, `<filter>`, `<query>`) and document metadata
    (`<meta>`, `<title>`) are skipped; `<script>`/`<style>`/`<link>` are
    kept as nodes and mounted client-side by DotHtmlAsset. `<md>` and
    `<markdown>` normalize to tag `"md"` with dedented raw markdown text.

    `path` is the node's structural position (e.g. ``body/0/2``). It
    yields a stable `DotNode.id`, so the frontend keys vnodes by identity
    rather than list index — letting an edited `<style>`/`<script>`
    reconcile in place across the editor's rebuilds instead of going stale.
    """
    attrs = {}
    for key, value in (element.attrs or {}).items():
        if isinstance(value, list):
            attrs[key] = " ".join(value)
        elif value is None:
            # Boolean attrs like `<filter ... search>` show up as None.
            attrs[key] = ""
        else:
            attrs[key] = str(value)

    if element.name in ("md", "markdown"):
        parsed_text = str(element.string if element.string is not None else element.decode_contents())
        authored = md_mask.authored(parsed_text) if md_mask is not None else None
        raw_md = parsed_text if authored is None else authored
        dedented_md = textwrap.dedent(raw_md).strip()
        return DotNode(
            id=f"{path}:md",
            tag="md",
            attrs=attrs,
            children=[],
            text=dedented_md,
            start_line=getattr(element, "sourceline", None),
        )

    children: list[DotNode] = []
    raw_text_parts: list[str] = []  # NavigableString raw bytes — strip only at finalization
    text_only = True

    for child in element.children:
        if isinstance(child, Comment):
            # HTML comments must not surface as text. BeautifulSoup makes
            # Comment a NavigableString subclass, so this check has to
            # come before the NavigableString branch.
            continue
        if isinstance(child, NavigableString):
            raw = str(child)
            if not raw.strip():
                continue
            if text_only:
                # Plain-text leaf so far — defer raw chunk until we know
                # whether an element child follows. We need the original
                # whitespace to survive promotion to mixed mode.
                raw_text_parts.append(raw)
                continue
            children.append(_text_node(_normalize_inline(raw), path, len(children)))
        elif isinstance(child, Tag):
            if child.name in _SKIP_TAGS:
                continue
            if text_only and raw_text_parts:
                # First element child after a run of text — promote each
                # deferred chunk to an inline `__text__` child so document
                # order AND boundary whitespace survive ("is <strong>x</strong>
                # after" stays "is x after", not "isxafter").
                for chunk in raw_text_parts:
                    children.append(_text_node(_normalize_inline(chunk), path, len(children)))
                raw_text_parts = []
            text_only = False
            children.append(_parse_node(child, f"{path}/{len(children)}", md_mask=md_mask))

    # Leaf node with text-only content keeps the legacy `text=` shape so the
    # `v-if="node.text"` renderer path stays simple. Strip here matches the
    # historical behavior callers expect on plain leaves.
    text = " ".join(p.strip() for p in raw_text_parts) if text_only and raw_text_parts else None

    return DotNode(
        id=f"{path}:{element.name}",
        tag=element.name,
        attrs=attrs,
        children=children,
        text=text,
        start_line=getattr(element, "sourceline", None),
    )


def _normalize_inline(raw: str) -> str:
    """Collapse internal whitespace runs to single spaces but keep a single
    leading/trailing space so inline neighbors don't smash into one another
    (`is <strong>negative</strong>` stays "is negative", not "isnegative")."""
    if not raw.strip():
        return ""
    lead = " " if raw[:1].isspace() else ""
    trail = " " if raw[-1:].isspace() else ""
    return lead + " ".join(raw.split()) + trail


def _text_node(text: str, parent_path: str, index: int) -> DotNode:
    """Wrap a text fragment in a synthetic node so it can sit inside `children`."""
    return DotNode(
        id=f"{parent_path}/{index}:__text__",
        tag="__text__",
        attrs={},
        children=[],
        text=text,
    )


def _propagate_kpi_source(node: DotNode) -> None:
    """Copy `source` (and the strip's `size` variant) from `<kpis>` onto each
    `<kpi>` child that lacks its own.

    This makes each `<kpi>` self-contained for the frontend renderer,
    which resolves datasets and the tile variant via `node.attrs`.
    """
    if node.tag == "kpis":
        src = node.attrs.get("source")
        size = node.attrs.get("size")
        for child in node.children:
            if child.tag != "kpi":
                continue
            if src and not child.attrs.get("source"):
                child.attrs["source"] = src
            if size and not child.attrs.get("size"):
                child.attrs["size"] = size
    for child in node.children:
        _propagate_kpi_source(child)


_INTERPOLATION_RE = re.compile(r"\{\{\s*(\w+)\s*\.\s*(\w+)(?:\s*\|\s*[^}]+)?\s*\}\}")


def is_literal_target(value: str) -> bool:
    """`target="1500000"` is the goal itself; `target="plan"` names a column carrying it.
    Mirrors the card's `Number.isFinite(Number(v))` so "nan"/"inf" read as columns on both sides."""
    try:
        return math.isfinite(float(value))
    except ValueError:
        return False


def _is_one_row_chart(node: DotNode) -> bool:
    """`<chart type="kpi|gauge">`, drawn by the frontend off the first row, so
    it is bound to `col` the way `<kpi>` is instead of taking whatever columns
    the compile LLM happens to emit."""
    return node.tag == "chart" and node.attrs.get("type", "") in ONE_ROW_CHART_TYPES


def _derive_required_columns(doc: DotDocument) -> None:
    """Populate `required_columns` on each query based on card references.

    Five kinds of references count:
      - `<kpi source="Q" col="C">`: `C` is required on `Q`, as is a
        `target="C2"` that names a column rather than stating the goal, and
        the whole a `share-of="C3"` divides it by.
      - `<chart type="gauge" source="Q" col="C">`: the gauge reads `C` off
        the same first row; its `target=` is always a literal number.
      - `<chart type="heatmap" source="Q" x= y= value= size=>`, the frontend
        pivots `Q` on exactly those columns.
      - `<kpi spark-source="S" spark-x="X" spark-y="Y">`: `X`/`Y` on `S`
        (plus `spark-compare` when it plots a comparison line).
      - Text nodes with `{{Q.C}}` interpolations: the same.
      - `<data-table source="Q">` with `<column>` children: every query column
        it reads (`table_query_columns`), but only while nothing else reads `Q`
        whole. A chart, an auto table, an `<if>`, a filter's options, a python
        input or a script takes whatever `Q` returns, and the contract is that
        the SELECT returns exactly this list, so `Q` then keeps its free schema
        (the build still fails a table reading a column `Q` did not return).

    Set semantics: deduped, order of first appearance preserved; a table's
    columns follow the tiles' and match them in any case.
    Queries not referenced by any such card keep `required_columns=[]`
    and are not enforced at compile time (charts and auto tables consume
    whatever columns the LLM emits).
    """
    queries_by_name = {q.name: q for q in doc.queries}

    def add_col(query_name: str, col: str) -> None:
        target = queries_by_name.get(query_name)
        if target is None:
            return
        if col and col not in target.required_columns:
            target.required_columns.append(col)

    tables: list[tuple[str, list[str]]] = []
    read_whole: set[str] = set()

    def walk(node: DotNode) -> None:
        source = node.attrs.get("source", "")
        if node.tag == "kpi":
            if source:
                add_col(source, node.attrs.get("col", ""))
                # delta-col is read off the same row as col; without registering it
                # the compile LLM is free to rename it, and agents have been observed
                # smuggling {{q.delta}} into hidden spans just to pin the alias.
                add_col(source, node.attrs.get("delta-col", ""))
                goal = node.attrs.get("target", "")
                if goal and not is_literal_target(goal):
                    add_col(source, goal)
                add_col(source, node.attrs.get("share-of", "").strip())
            spark_src = node.attrs.get("spark-source")
            if spark_src:
                add_col(spark_src, node.attrs.get("spark-x", ""))
                add_col(spark_src, node.attrs.get("spark-y", ""))
                add_col(spark_src, node.attrs.get("spark-compare", ""))
        elif _is_one_row_chart(node):
            add_col(source, node.attrs.get("col", ""))
            if node.attrs.get("type") == "kpi":
                # The legacy tile reads its share as `<kpi>` does.
                add_col(source, node.attrs.get("share-of", "").strip())
            if not node.attrs.get("col"):
                read_whole.add(source)
        elif node.tag == "chart" and node.attrs.get("type", "") in NATIVE_MATRIX_CHART_TYPES:
            # An exact alias contract requires every matrix role to be named.
            roles = [node.attrs.get(attr, "") for attr in ("x", "y", "value")]
            if all(roles):
                for col in [*roles, node.attrs.get("size", "")]:
                    add_col(source, col)
            else:
                read_whole.add(source)
        elif native_chart_kind(node) is not None:
            columns = native_chart_alias_columns(node.attrs)
            if columns:
                for col in columns:
                    add_col(source, col)
            else:
                read_whole.add(source)
        elif node.tag == "markers" and source:
            for attr in ("x", "label", "kind", "until"):
                add_col(source, node.attrs.get(attr, ""))
        elif node.tag == "data-table" and (reads := table_query_columns(node)) is not None:
            tables.append((source, reads))
        elif source and node.tag != "kpis":
            read_whole.add(source)
        if node.tag != "kpi" and node.attrs.get("spark-source"):
            read_whole.add(node.attrs["spark-source"])
        if node.text:
            for m in _INTERPOLATION_RE.finditer(node.text):
                add_col(m.group(1), m.group(2))
        for child in node.children:
            walk(child)

    walk(doc.body)
    if not tables:
        return
    consumers = query_consumers(doc)
    for source, reads in tables:
        # Cards and {{Q.C}} were sorted above; a filter's options, a python input and a script read Q whole.
        query = queries_by_name.get(source)
        if (
            query is None
            or source in read_whole
            or consumers.dynamic_script_access
            or consumers.consumers.get(source, set()) - {"card", "text"}
        ):
            continue
        held = {column.lower() for column in query.required_columns}
        for column in reads:
            if column.lower() not in held:
                held.add(column.lower())
                query.required_columns.append(column)


# ── Query consumption ─────────────────────────────────────────────────

# A first arg that isn't a lone string literal — `dot.data(name)`, `dot.data(`q_${i}`)`,
# `dot.data('q_' + i)` — means the accessed query name is only known at runtime. "Static"
# therefore requires a complete quoted literal immediately followed by `,` or `)`; a
# template literal counts only without `${…}` interpolation.
# `\s*+` is possessive: a backtrackable `\s*` could retreat before the whitespace and
# pass the negative lookahead there, misreading `dot.data( 'x')` as dynamic.
_STATIC_SDK_ARG = r"(?:\"[^\"\\\n]*\"|'[^'\\\n]*'|`(?:[^`$\\\n]|\$(?!\{))*`)\s*[,)]"
_DYNAMIC_SDK_ACCESS_RE = re.compile(rf"\bdot\s*\.\s*(?:data|onData|columns|query)\s*\(\s*+(?!{_STATIC_SDK_ARG})")
_SDK_ENUMERATION_RE = re.compile(r"\bdot\s*\.\s*queries\b")


@dataclass
class QueryConsumers:
    """Who consumes each declared query — the single source of truth behind every
    "unused query" judgement (the lineage eye-off badge and the build advisory use
    this same detector, so they can never disagree)."""

    # query name → consumer kinds: "card" (any `source=`, incl. `<if>`/`<kpi>`),
    # "text" ({{q.col}} prose), "filter" (options-query=), "query" (python inputs=),
    # "script" (name appears as a quoted literal in <script> / inline-handler JS).
    consumers: dict[str, set[str]] = field(default_factory=dict)
    # Consumption is unprovable: a <script> accesses queries dynamically (non-literal
    # `dot.data(...)` arg, `dot.queries()` enumeration) or loads same-origin JS whose
    # contents this scan can't see. Then no query may be flagged unused.
    dynamic_script_access: bool = False

    def unused(self, queries: list[DotQuery]) -> list[str]:
        if self.dynamic_script_access:
            return []
        return [q.name for q in queries if not self.consumers.get(q.name)]


def query_consumers(doc: DotDocument) -> QueryConsumers:
    """Detect every way the app consumes each declared query.

    Deliberately errs toward "used": a false "unused" tells an agent to delete live
    code (this exact mistake would blank a custom-JS dashboard whose queries are read
    only via `dot.onData`), while a false "used" merely misses a cleanup. Script
    detection is a quoted-literal scan over `<script>` bodies and attribute values
    (inline handlers), so aliased or wrapped SDK calls still count. A relative /
    same-origin `<script src>` can hold app-specific SDK calls this scan can't see, so
    it counts as dynamic access; CDN-origin libraries are assumed generic.
    """
    from urllib.parse import urlparse

    def origin_of(url: str | None) -> str | None:
        if not url:
            return None
        try:
            parsed = urlparse(str(url).strip())
        except (ValueError, AttributeError):
            return None
        if not parsed.netloc:
            return None
        scheme = parsed.scheme if parsed.scheme in ("http", "https") else "https"
        return f"{scheme}://{parsed.netloc}"

    declared = {query.name for query in doc.queries}
    consumers: dict[str, set[str]] = {}
    local_script_src = False

    def add(name: str | None, kind: str) -> None:
        if name and name in declared:
            consumers.setdefault(name, set()).add(kind)

    for query in doc.queries:
        for upstream in query.inputs:
            add(upstream, "query")
    # A filter's lead-table can name a sibling <query type="data"> whose rows populate
    # the dropdown (see _synthesize_options_queries) — that's consumption too.
    for param in doc.config.params.values():
        add(param.options_query, "filter")
        add(param.lead_table, "filter")
    add(doc.default_lead_table, "filter")

    script_texts: list[str] = []

    def walk(node: DotNode) -> None:
        nonlocal local_script_src
        add(node.attrs.get("source"), "card")
        add(node.attrs.get("spark-source"), "card")
        script_texts.extend(node.attrs.values())
        if node.tag == "script":
            src = node.attrs.get("src")
            if src and origin_of(src) is None:
                local_script_src = True
            if node.text:
                script_texts.append(node.text)
            return
        if node.tag != "style" and node.text:
            for name, _ in _INTERPOLATION_RE.findall(node.text):
                add(name, "text")
        for child in node.children:
            walk(child)

    walk(doc.body)

    blob = "\n".join(script_texts)
    for name in declared:
        if re.search(rf"[\"'`]{re.escape(name)}[\"'`]", blob):
            add(name, "script")
    return QueryConsumers(
        consumers=consumers,
        dynamic_script_access=local_script_src
        or bool(_DYNAMIC_SDK_ACCESS_RE.search(blob) or _SDK_ENUMERATION_RE.search(blob)),
    )


# ── What is on screen ─────────────────────────────────────────────────

_TABS_TAGS = frozenset({"tabs", "dot-tabs"})
_TAB_TAGS = frozenset({"tab", "dot-tab"})
_FILTER_PLACES = frozenset({"filter-bar", "dot-filter-bar", "control"})
# The attributes that bind a card to a dataset, the same two `query_consumers` reads.
_DATA_BINDING_ATTRS = ("source", "spark-source")


@dataclass(frozen=True)
class ScreenLane:
    """The queries behind what a viewer can see, which run before the rest.

    `names` is None when the scheduler should use one lane for all queries.
    `reason` then says why (no_tabs | all_on_screen | script | unknown_tab | no_ids | empty)."""

    names: frozenset[str] | None
    reason: str


def _tab_entries(node: DotNode) -> list[tuple[str, DotNode]]:
    """(id, tab) pairs, with the ids DotTabs.vue gives them."""
    tabs = [child for child in node.children if child.tag in _TAB_TAGS]
    return [
        (tab.attrs.get("id") or tab.attrs.get("label") or tab.attrs.get("title") or f"tab-{index}", tab)
        for index, tab in enumerate(tabs)
    ]


def _split_names(raw: str) -> list[str]:
    return [name.strip() for name in raw.split(",") if name.strip()]


def queries_on_screen(doc: DotDocument, chosen: dict[str, str]) -> ScreenLane:
    """What the viewer sees when each `<tabs>` shows its chosen tab (`chosen` maps a
    `<tabs>` node id to a tab id; a group it leaves out shows its default, as DotTabs).

    On screen: the chosen tab of every visible group, everything outside tabs (`<if>`
    bodies included, since Dot cannot evaluate them), every query a script names
    wherever it is mounted, the options of the filters shown there, and the inputs of
    all of these. When unsure, a query is on screen. Run on the document after options
    synthesis, so `_opts_*` queries are known."""
    groups: dict[str, list[tuple[str, DotNode]]] = {}

    def find_groups(node: DotNode) -> bool:
        if node.tag in _TABS_TAGS:
            if node.id is None:
                return False
            groups[node.id] = _tab_entries(node)
        return all(find_groups(child) for child in node.children)

    if not find_groups(doc.body):
        return ScreenLane(None, "no_ids")
    if not any(groups.values()):
        return ScreenLane(None, "no_tabs")
    for group, tab in chosen.items():
        if group not in groups or tab not in {tab_id for tab_id, _ in groups[group]}:
            return ScreenLane(None, "unknown_tab")
    consumers = query_consumers(doc)
    if consumers.dynamic_script_access:
        return ScreenLane(None, "script")

    queries = {query.name: query for query in doc.queries}
    # A script may read any dataset it names, from wherever it is mounted.
    seeds = {name for name, kinds in consumers.consumers.items() if "script" in kinds}
    shown: set[str] = set()
    placed: set[str] = set()
    every_filter = False

    def visit(node: DotNode, on_screen: bool) -> None:
        nonlocal every_filter
        if node.tag in _FILTER_PLACES:
            raw = (
                node.attrs.get("filters")
                if node.tag != "control"
                else (node.attrs.get("for") or node.attrs.get("name"))
            )
            if raw is None:
                every_filter = every_filter or on_screen
            else:
                names = _split_names(raw)
                placed.update(names)
                if on_screen:
                    shown.update(names)
        if node.tag in ("script", "style"):
            return
        if on_screen:
            # The same detectors as query_consumers, so "used" and "on screen" never disagree:
            # a card's data binding and `{{q.c}}` prose (the renderer interpolates text only).
            seeds.update(node.attrs[attr] for attr in _DATA_BINDING_ATTRS if node.attrs.get(attr))
            if node.text:
                seeds.update(name for name, _ in _INTERPOLATION_RE.findall(node.text))
        if node.tag in _TABS_TAGS:
            entries = groups[node.id or ""]
            ids = [tab_id for tab_id, _ in entries]
            pick = chosen.get(node.id or "") or node.attrs.get("default-tab")
            if pick not in ids:
                pick = ids[0] if ids else None
            for tab_id, tab in entries:  # duplicate ids: every panel with it shows, as in DotTabs
                visit(tab, on_screen and tab_id == pick)
            return  # DotTabs renders its tab children only
        for child in node.children:
            visit(child, on_screen)

    visit(doc.body, True)
    for key, param in doc.config.params.items():
        names = {key, param.name or key}
        # A filter's dropdown is on screen unless every place that renders it is hidden.
        if param.options_query and (every_filter or names & shown or not names & placed):
            seeds.add(param.options_query)

    lane: set[str] = set()
    pending = [name for name in seeds if name in queries and not queries[name].on_demand]
    while pending:
        name = pending.pop()
        if name not in lane:
            lane.add(name)
            pending.extend(upstream for upstream in queries[name].inputs if upstream in queries)
    if not lane:
        return ScreenLane(None, "empty")
    roots = {query.name for query in doc.queries if not query.on_demand} | doc.options_query_names
    if roots <= lane:
        return ScreenLane(None, "all_on_screen")
    return ScreenLane(frozenset(lane), "on")


# ── Validation ────────────────────────────────────────────────────────


def _validate_kpi_sparkline(
    node: DotNode,
    element_ref: str,
    query_names: set[str],
    errors: list[CompilationError],
) -> None:
    """The sparkline trio is opt-in but all-or-nothing — spark-x/spark-y become the
    series query's exact SELECT alias set, so a missing one fails far from its cause."""
    spark_source = node.attrs.get("spark-source")
    spark_x = node.attrs.get("spark-x")
    spark_y = node.attrs.get("spark-y")

    if spark_source and spark_source not in query_names:
        matches = get_close_matches(spark_source, sorted(query_names), n=1, cutoff=0.5)
        suggestion = matches[0] if matches else None
        msg = f"references undefined query '{spark_source}'"
        if suggestion:
            msg += f" — Did you mean '{suggestion}'?"
        errors.append(
            CompilationError(
                element=element_ref,
                attr="spark-source",
                message=msg,
                code="ERR-QUERY-REF",
                suggestion=suggestion,
                fix=(
                    f'Change spark-source="{spark_source}" to spark-source="{suggestion}".'
                    if suggestion
                    else f'Declare <query name="{spark_source}" ...> in <head>.'
                ),
            )
        )

    if spark_source:
        for attr, value, role in (("spark-x", spark_x, "ordering"), ("spark-y", spark_y, "value")):
            if not value:
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr=attr,
                        message=f"<kpi spark-source=...> also needs `{attr}` naming the {role} column",
                    )
                )
    elif spark_x or spark_y:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="spark-source",
                message="<kpi spark-x=/spark-y=> also needs `spark-source` naming the series query",
            )
        )

    if node.attrs.get("spark-compare") and not spark_source:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="spark-compare",
                message="<kpi spark-compare=...> also needs `spark-source` naming the series query",
            )
        )


def _validate_kpi_target(node: DotNode, element_ref: str, errors: list[CompilationError]) -> None:
    target = node.attrs.get("target")

    if target is not None and not target.strip():
        errors.append(
            CompilationError(
                element=element_ref,
                attr="target",
                message="<kpi target=...> needs a number or the name of a column holding the goal",
            )
        )

    if node.attrs.get("target-label") and not target:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="target-label",
                message="<kpi target-label=...> also needs `target` naming the goal",
            )
        )


def _validate_kpi_share(node: DotNode, element_ref: str, errors: list[CompilationError]) -> None:
    share_of = node.attrs.get("share-of")
    if share_of is not None and not share_of.strip():
        errors.append(
            CompilationError(
                element=element_ref,
                attr="share-of",
                message="<kpi share-of=...> needs the name of the column holding the whole",
            )
        )
    if node.attrs.get("share-label") and not share_of:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="share-label",
                message="<kpi share-label=...> also needs `share-of` naming the whole",
            )
        )


def _validate_gauge_range(node: DotNode, element_ref: str, errors: list[CompilationError]) -> None:
    """A gauge's range is stated, never inferred, so a typo in it cannot be
    recovered at render time: `Number("oops")` is NaN and the card draws an
    empty arc — or silently drops the target tick — while still reporting a
    successful build. Fail at compile time instead."""
    bounds: dict[str, float] = {}
    for attr in ("min", "max", "target"):
        raw = node.attrs.get(attr)
        if raw is None or raw == "":
            continue
        try:
            value = float(raw)
        except ValueError:
            value = math.nan
        if not math.isfinite(value):
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr=attr,
                    message=f'<chart type="gauge" {attr}=...> needs a number, got {raw!r}',
                )
            )
            continue
        bounds[attr] = value

    low, high = bounds.get("min"), bounds.get("max")
    if low is not None and high is not None and high <= low:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="max",
                message=f'<chart type="gauge"> needs max ({high:g}) above min ({low:g}) — the arc has nowhere to fill',
            )
        )


def _validate_tooltip_attrs(node: DotNode, kind: str, element_ref: str, errors: list[CompilationError]) -> None:
    """The hover card's attributes on the kind of chart that is drawing.

    A `tooltip-sort` on a pie or any `tooltip-*` on a heatmap draws nothing and
    says nothing, the silent no-op the rest of these attributes are validated
    to prevent, so it is refused by name, pointing at what that chart does
    have."""
    why = {
        "pie": (
            "a pie's hover card names one slice, so there is nothing there to order, to cap or to total"
            ", drop it; `tooltip-extra` reads the columns of that slice's own row"
        ),
        "heatmap": (
            "a heatmap's hover card names one cell of a pivot rather than a row behind a reading"
            ", drop it; `size` and `size-label` carry a per-row reading"
        ),
    }.get(kind, "this chart's hover card does not take it, drop it")
    for attr in TOOLTIP_ATTRS:
        if attr in NATIVE_CHART_ATTRS[kind] or node.attrs.get(attr) is None:
            continue
        errors.append(CompilationError(element=element_ref, attr=attr, message=f"`{attr}` does nothing here: {why}"))


def _validate_tooltip_extra(node: DotNode, element_ref: str, errors: list[CompilationError]) -> None:
    """`tooltip-extra="units:integer, margin:percent"`, a column, optionally
    with the reading it takes.

    The columns register as required aliases like `x` and `y`, so a name the
    query never emits is caught there; what is caught here is the format after
    the colon, which would otherwise print a revenue as a bare number, and a
    column the chart already draws, which would print the same reading twice."""
    # An extra is a column the chart does NOT plot. Naming a drawn one gives
    # `Jan / Revenue $100 / Revenue $100`, the silent no-op the rest of this
    # surface is validated to prevent. A pie's card maps `x` / `y` onto its own
    # label and value, so it reads the same attributes.
    drawn = {
        (node.attrs.get("x") or "").strip().lower(): "x",
        (node.attrs.get("series") or "").strip().lower(): "series",
    }
    drawn.update({col.lower(): "y" for col in _csv_list(node.attrs.get("y"))})
    drawn.pop("", None)
    for entry in _csv_list(node.attrs.get("tooltip-extra")):
        column, _, fmt = entry.partition(":")
        column = column.strip()
        if not column:
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr="tooltip-extra",
                    message=f"`tooltip-extra` needs a column name, got {entry!r}",
                )
            )
        elif fmt and fmt.strip() not in VALID_KPI_FORMATS:
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr="tooltip-extra",
                    message=(
                        f"unknown reading '{fmt.strip()}' for '{column}' in tooltip-extra, "
                        f"valid: {', '.join(sorted(VALID_KPI_FORMATS))} (omit the colon for the column's own reading)"
                    ),
                )
            )
        elif column.lower() in drawn:
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr="tooltip-extra",
                    message=(
                        f"`tooltip-extra` cannot name '{column}': this chart already draws it as "
                        f"`{drawn[column.lower()]}`, and the card would read it twice. "
                        "An extra is a column the chart does not plot, drop it."
                    ),
                )
            )


def _validate_native_chart_attrs(node: DotNode, kind: str, element_ref: str, errors: list[CompilationError]) -> None:
    """The attributes of a chart the kit draws, against what its kind reads
    (`NATIVE_CHART_ATTRS`).

    Every attribute a kind reads lands on a typed component prop, so an
    unrecognised value would fall back to a default and draw a chart the author
    did not ask for: say what arrived and what is allowed instead, as `fmt`
    does. A legacy spelling (`NATIVE_CHART_ENUM_ALIASES`) is rewritten to the
    value it means. Kit vocabulary that came with the kinds reading it is
    refused by name on any other (`NATIVE_CHART_KIND_BOUND_ATTRS`, the hover
    card's); anything else a kind ignores is the build's advisory
    (`native_chart_attribute_advice`), because live apps carry some."""
    reads = native_chart_reads(node, kind)
    _validate_tooltip_attrs(node, kind, element_ref, errors)
    if "tooltip-extra" in reads:
        _validate_tooltip_extra(node, element_ref, errors)
    for attr in NATIVE_CHART_KIND_BOUND_ATTRS:
        if attr in node.attrs and attr not in reads:
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr=attr,
                    message=f"{attr} supports native {', '.join(_kinds_reading(attr))} charts.",
                )
            )
    if kind == "bar" and node.attrs.get("stacked") is not None:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="stacked",
                message=(
                    '`stacked` has no effect on native bars. Remove it and use `mode="stacked"` '
                    'or `type="stacked-bar"` to stack; use `mode="grouped"` for unstacked bars.'
                ),
            )
        )
    if kind == "bar" and node.attrs.get("stack-total", "false").strip().lower() in ("", "true"):
        # A written `mode` outranks the stack a type spells, as the kit's `nativeChart` reads them.
        spelled = {"stacked-bar": "stacked", "stacked-bar-100": "stacked-100"}.get(node.attrs.get("type", ""), "")
        if (node.attrs.get("mode", "").strip().lower() or spelled) != "stacked":
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr="stack-total",
                    message=(
                        '`stack-total` prints the total of each stack: use it with `mode="stacked"` or '
                        '`type="stacked-bar"` (a 100% stack totals 100% everywhere).'
                    ),
                )
            )
    for attr, (low, high) in NATIVE_CHART_RANGE_ATTRS.items():
        given = node.attrs.get(attr)
        if given is None or attr not in reads:
            continue
        try:
            value = (
                float(given)
                if re.fullmatch(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?", given.strip())
                else math.nan
            )
        except ValueError:
            value = math.nan
        if not math.isfinite(value) or not low <= value <= high:
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr=attr,
                    message=f"{attr} needs a number from {low} to {high}, got {given!r}.",
                )
            )
    for attr, valid in NATIVE_CHART_ENUM_ATTRS.items():
        given = node.attrs.get(attr)
        if given is None or attr not in reads:
            continue
        folded = given.strip().lower()
        canonical = NATIVE_CHART_ENUM_ALIASES.get(attr, {}).get(folded, folded)
        if canonical in valid:
            node.attrs[attr] = canonical
            continue
        errors.append(
            CompilationError(
                element=element_ref, attr=attr, message=f"unknown {attr} '{given}', valid: {_valid_values(valid)}"
            )
        )
    for attr in NATIVE_CHART_NUMBER_ATTRS:
        given = node.attrs.get(attr)
        if not given or attr not in reads:
            continue
        try:
            value = float(given)
        except ValueError:
            value = math.nan
        if not math.isfinite(value) or value < 0:
            errors.append(
                CompilationError(
                    element=element_ref, attr=attr, message=f"<chart {attr}=...> needs a number, got {given!r}"
                )
            )


def _annotatable_kinds() -> str:
    """The card kinds that take an annotation, named the way an author writes
    them, the half of the refusal that says where the annotation *can* go."""
    kinds = sorted(
        k
        for k in {*NATIVE_COLUMN_CHART_TYPES.values(), *NATIVE_MATRIX_CHART_TYPES}
        if ANNOTATION_TAGS_BY_KIND.get(k, CHART_ANNOTATION_ATTRS)
    )
    return f"{', '.join(kinds[:-1])} and {kinds[-1]}" if len(kinds) > 1 else kinds[0]


def _unannotatable_reason(node: DotNode) -> str:
    """Why this card cannot carry an annotation, and what to do about it.

    **Five** different mistakes reach this one refusal, and the sentence after
    it is the only part with any value, so it has to be true of the card in
    front of the author. Telling the writer of a `<chart type="gauge">` to name
    `x` and `y` is advice that cannot work: they already have both, and no
    attribute makes a gauge annotatable. Same for the seven types the kit has
    no component for at all, which go to the viz LLM whatever they name."""
    if node.tag != "chart":
        return f": a <{node.tag}> has none, so move it into the <chart> it annotates"
    if node.attrs.get("variant") == "pills":
        return ', `variant="pills"` is the card\'s own rendering, not a drawn chart; drop it to have Dot draw this one'
    chart_type = node.attrs.get("type", "")
    takes = f"the kinds that take annotations are {_annotatable_kinds()}"
    # A card Dot draws itself, but off one row (a KPI tile, a gauge): there is
    # no plot for a note to be pinned to and never will be.
    if chart_type in ONE_ROW_CHART_TYPES:
        return f", Dot draws a {chart_type} itself, but it has no place for one; {takes}"
    # A type the kit has no component for: Plotly draws it whatever it names.
    if chart_type and chart_type not in NATIVE_COLUMN_CHART_TYPES and chart_type not in NATIVE_MATRIX_CHART_TYPES:
        return f", the chart kit does not draw a {chart_type}, so this card goes to the viz LLM and Plotly; {takes}"
    return ", name `x` and `y` (or `series`) on the chart so it is drawn natively"


def _validate_computed_anchor(
    child: DotNode,
    drawn_kind: str | None,
    child_ref: str,
    errors: list[CompilationError],
) -> None:
    """`at`, `of`, and the readings a label may carry.

    `at` is what lets an annotation point at the data instead of at a number
    the author typed, so its words are a vocabulary rather than free text: a
    `<note at="peak">` would resolve to nothing and draw nothing, which is the
    silent no-op the rest of this markup is checked to prevent. A level is not
    a point, `mean` has no period to stand at, and that mistake gets its own
    sentence, because the tag that *does* take it is one line away.

    `of` names a series, which only the rows can confirm (that is an advisory,
    `annotation_warnings`); what is decidable here is that a chart drawing one
    series has nothing for it to pick out at all.

    A `<markers>` is out of all of this by construction: its attributes name
    columns on its own query, so `{value}` there would be a column called
    `{value}` and there is no `at` to have a vocabulary."""
    if child.tag in COLUMN_ANNOTATION_TAGS:
        return
    at = child.attrs.get("at")
    if at:
        allowed = ANNOTATION_AT_WORDS.get(child.tag, frozenset())
        if at not in allowed:
            level_not_point = at in ANNOTATION_LEVEL_WORDS and allowed is ANNOTATION_POINT_WORDS
            message = (
                f"<{child.tag}> pins to a point and '{at}' is a level, "
                f'write it as <ref-line at="{at}">, or name a point: {", ".join(sorted(allowed))}'
                if level_not_point
                else f"unknown at '{at}', valid: {', '.join(sorted(allowed))}"
            )
            errors.append(CompilationError(element=child_ref, attr="at", message=message))
        for attr, says in ANNOTATION_AT_REPLACES.get(child.tag, ()):
            if child.attrs.get(attr):
                errors.append(
                    CompilationError(
                        element=child_ref,
                        attr="at",
                        message=(
                            f"`at` and `{attr}` both say {says}, write one. "
                            f"`at` reads it from the rows, `{attr}` is the value you typed"
                        ),
                    )
                )
    if child.attrs.get("of") and drawn_kind in SINGLE_SERIES_KINDS:
        errors.append(
            CompilationError(
                element=child_ref,
                attr="of",
                message=(f"a {drawn_kind} draws one series, so `of` names nothing here, drop it"),
            )
        )
    readings = ANNOTATION_READINGS_BY_TAG.get(child.tag, ANNOTATION_READINGS)
    for attr in ANNOTATION_LABEL_ATTRS:
        for name in _ANNOTATION_PLACEHOLDER_RE.findall(child.attrs.get(attr) or ""):
            # A level is a height and has no x, even the peak's: a reference line
            # has an `{x}` only where it stands at one, and drew nothing otherwise.
            if name == "x" and child.tag == "ref-line" and not child.attrs.get("x"):
                errors.append(
                    CompilationError(
                        element=child_ref,
                        attr=attr,
                        message=(
                            "`{x}` names nothing on a level: a <ref-line> has an x only where it stands at "
                            "one (`x=`), print the level with `{value}`"
                        ),
                    )
                )
                continue
            if name in readings:
                continue
            message = (
                f"<{child.tag}> carries no reading of its own, it spans a range, so write the "
                f"number into `{attr}` yourself"
                if not readings
                else (
                    f"unknown reading '{{{name}}}' in `{attr}`; "
                    f"valid: {', '.join('{' + r + '}' for r in sorted(readings))}"
                )
            )
            errors.append(CompilationError(element=child_ref, attr=attr, message=message))


def _validate_chart_annotations(
    node: DotNode,
    drawn_kind: str | None,
    element_ref: str,
    errors: list[CompilationError],
) -> None:
    """`<note>`, `<ref-line>`, `<ref-band>` and `<highlight>`, wherever they are
    written.

    They are drawn into a chart's own default slot, so only a chart the frontend
    draws has a slot to put them in: on a chart that still goes to the viz LLM
    they would be dropped without a word, which is the mistake an author makes by
    forgetting `x`/`y` on an otherwise native chart, and on a `<data-table>` or
    a `<kpi>` they would be dropped just as silently, which is why every card is
    scanned rather than only a `<chart>`. Each kind takes the annotations it can
    actually draw (`ANNOTATION_TAGS_BY_KIND`): a grid anchors by label and has no
    axis scales, a ring has neither an axis nor a range.

    Every other element child is left alone: a `<chart>`'s content is its
    request prose, and prose has always carried inline markup
    (`month on X, <strong>revenue</strong> on Y`). Only a near-miss of an
    annotation tag is named, since `<ref_line>` draws nothing and would
    otherwise say nothing either."""
    annotatable = drawn_kind in NATIVE_COLUMN_CHART_TYPES.values() or drawn_kind in NATIVE_MATRIX_CHART_TYPES
    allowed_tags = ANNOTATION_TAGS_BY_KIND.get(drawn_kind or "", frozenset(CHART_ANNOTATION_ATTRS))
    right_axis = drawn_kind == "combo" and bool(node.attrs.get("right"))

    for child in node.children:
        if child.tag not in CHART_ANNOTATION_ATTRS:
            near = get_close_matches(child.tag, CHART_ANNOTATION_ATTRS, n=1, cutoff=0.8)
            if near:
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr=child.tag,
                        message=f"unknown chart child '{child.tag}', did you mean <{near[0]}>?",
                    )
                )
            continue
        if not annotatable:
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr=child.tag,
                    message=(
                        f"<{child.tag}> is an annotation, and only a chart Dot draws itself "
                        f"can carry one{_unannotatable_reason(node)}"
                    ),
                )
            )
            continue
        if child.tag not in allowed_tags:
            if not allowed_tags:
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr=child.tag,
                        message=f"<{child.tag}> is not supported on {drawn_kind} charts.",
                    )
                )
                continue
            # A `<markers>` anchors to a *period* on the category axis rather
            # than to a value on the value axis, so it gets the sentence that
            # is true of it: a ring has no axis at all, and a grid's columns
            # are labels a marker's dates cannot be matched against.
            anchors = (
                "matches its rows to the periods on a category axis"
                if child.tag in COLUMN_ANNOTATION_TAGS
                else "anchors to a value on an axis"
            )
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr=child.tag,
                    message=(
                        f"<{child.tag}> {anchors}, and a {drawn_kind} has none, "
                        f"a {drawn_kind} takes {', '.join('<' + t + '>' for t in sorted(allowed_tags))}"
                    ),
                )
            )
            continue
        child_ref = f"{element_ref} > {child.tag}"
        unknown = sorted(set(child.attrs) - CHART_ANNOTATION_ATTRS[child.tag])
        if unknown:
            errors.append(
                CompilationError(
                    element=child_ref,
                    attr=unknown[0],
                    message=(
                        f"<{child.tag}> takes no '{unknown[0]}'; "
                        f"valid: {', '.join(sorted(CHART_ANNOTATION_ATTRS[child.tag]))}"
                    ),
                )
            )
        for attr in CHART_ANNOTATION_REQUIRED.get(child.tag, ()):
            if not child.attrs.get(attr):
                errors.append(
                    CompilationError(
                        element=child_ref,
                        attr=attr,
                        message=f"<{child.tag}> needs `{attr}`, it has nothing to say without it",
                    )
                )
        groups = CHART_ANNOTATION_ALTERNATIVES.get(child.tag, ())
        if groups and not any(all(child.attrs.get(a) for a in group) for group in groups):
            wanted = " or ".join(" and ".join(f"`{a}`" for a in group) for group in groups)
            errors.append(
                CompilationError(
                    element=child_ref,
                    attr=groups[0][0],
                    message=f"<{child.tag}> needs {wanted}, it marks nothing without one",
                )
            )
        _validate_computed_anchor(child, drawn_kind, child_ref, errors)
        placement = child.attrs.get("placement")
        if placement and placement not in VALID_ANNOTATION_PLACEMENTS:
            errors.append(
                CompilationError(
                    element=child_ref,
                    attr="placement",
                    message=(
                        f"unknown placement '{placement}', valid: {', '.join(sorted(VALID_ANNOTATION_PLACEMENTS))}"
                    ),
                )
            )
        weight = child.attrs.get("weight")
        if weight and weight not in VALID_ANNOTATION_WEIGHTS:
            errors.append(
                CompilationError(
                    element=child_ref,
                    attr="weight",
                    message=(
                        f"unknown weight '{weight}', valid: {', '.join(sorted(VALID_ANNOTATION_WEIGHTS))}"
                        f", `quiet` is marginalia, `loud` is the one that is the point"
                    ),
                )
            )
        axis = child.attrs.get("axis")
        if axis and axis not in VALID_ANNOTATION_AXES:
            errors.append(
                CompilationError(
                    element=child_ref,
                    attr="axis",
                    message=f"unknown axis '{axis}', valid: {', '.join(sorted(VALID_ANNOTATION_AXES))}",
                )
            )
        elif axis == "right" and not right_axis:
            errors.append(
                CompilationError(
                    element=child_ref,
                    attr="axis",
                    message=(
                        'axis="right" reads a value on a right axis this chart has none of, '
                        'only <chart type="combo" right="..."> has one'
                    ),
                )
            )


def _validate_on_demand_sources(node: DotNode, lazy_names: set[str], errors: list[CompilationError]) -> None:
    """Main-page bindings cannot silently wait for an imperative detail call."""
    if node.tag in {"script", "style"}:
        return
    if node.text:
        for source, _column in _INTERPOLATION_RE.findall(node.text):
            if source in lazy_names:
                errors.append(
                    CompilationError(
                        element=node.tag,
                        message=(
                            f"On-demand query '{source}' cannot be used in a main-page interpolation. "
                            "Use dot.query for a detail view, or remove on-demand for a main-page dataset."
                        ),
                    )
                )
    for attr in ("source", "spark-source"):
        source = node.attrs.get(attr)
        if source in lazy_names and (attr == "spark-source" or node.tag in _SOURCE_TAGS):
            errors.append(
                CompilationError(
                    element=node.tag,
                    attr=attr,
                    message=(
                        f"On-demand query '{source}' cannot be bound directly to this element. "
                        "Use dot.query for a detail view, or remove on-demand for a main-page dataset."
                    ),
                )
            )
    for child in node.children:
        _validate_on_demand_sources(child, lazy_names, errors)


_SWALLOWED_BLOCK_TAGS = frozenset(
    {"chart", "data-table", "kpis", "grid", "row", "tabs", "tab", "filter-bar", "section", "header", "footer"}
)


def _validate_card_sources(
    node: DotNode,
    query_names: set[str],
    errors: list[CompilationError],
    *,
    parent_missing_source: str | None = None,
) -> None:
    """Every `source=` on a card must reference a declared query, with accurate line numbers."""
    before_err_count = len(errors)
    tag = node.tag
    source = node.attrs.get("source")
    node_id = node.attrs.get("id", "")
    element_ref = f"{tag}#{node_id}" if node_id else tag
    own_missing_source: str | None = None

    # Catch missing required `source=` on data-bound cards
    if tag in {"chart", "data-table"} and not source:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="source",
                message=f'<{tag}> is missing required `source="..."` attribute naming a declared <query>.',
                start_line=node.start_line,
            )
        )
    elif tag == "kpis" and not source:
        kpi_children = [c for c in node.children if c.tag == "kpi"]
        if any(not c.attrs.get("source") for c in kpi_children):
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr="source",
                    message='<kpis> needs a `source="..."` attribute (or each child <kpi> must specify its own `source`).',
                    start_line=node.start_line,
                )
            )

    # Catch unclosed <chart> or <data-table> tags swallowing sibling block elements
    if tag in {"chart", "data-table"}:
        for child in node.children:
            if child.tag in _SWALLOWED_BLOCK_TAGS:
                errors.append(
                    CompilationError(
                        element=element_ref,
                        message=(
                            f"Unclosed <{tag}> tag swallowed sibling <{child.tag}> — "
                            f"close <{tag}> with `/>` or `</{tag}>`."
                        ),
                        start_line=node.start_line,
                    )
                )
                break

    if source and tag in _SOURCE_TAGS and source not in query_names:
        own_missing_source = source
        if not (tag == "kpi" and parent_missing_source == source):
            matches = get_close_matches(source, sorted(query_names), n=1, cutoff=0.5)
            suggestion = matches[0] if matches else None
            msg = f"references undefined query '{source}'"
            if suggestion:
                msg += f" — Did you mean '{suggestion}'?"
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr="source",
                    message=msg,
                    start_line=node.start_line,
                    code="ERR-QUERY-REF",
                    suggestion=suggestion,
                    fix=(
                        f'Change source="{source}" to source="{suggestion}".'
                        if suggestion
                        else f'Declare <query name="{source}" ...> in <head>.'
                    ),
                )
            )

    chart_type = node.attrs.get("type")
    if chart_type and tag == "chart" and chart_type not in VALID_CHART_TYPES:
        matches = get_close_matches(chart_type.strip().lower(), sorted(VALID_CHART_TYPES), n=1, cutoff=0.5)
        suggestion = matches[0] if matches else None
        did_you_mean = f" Did you mean '{suggestion}'?" if suggestion else ""
        errors.append(
            CompilationError(
                element=element_ref,
                attr="type",
                message=(
                    f"unknown chart type '{chart_type}', valid: {', '.join(sorted(VALID_CHART_TYPES))}.{did_you_mean}"
                ),
                code="ERR-CHART-TYPE",
                suggestion=suggestion,
                fix=(
                    f'Change type="{chart_type}" to type="{suggestion}".'
                    if suggestion
                    else f"Use one of: {', '.join(sorted(VALID_CHART_TYPES))}."
                ),
            )
        )

    # A native chart prints its values through the same formatter `<kpi>` uses,
    # so it answers to the same `fmt` vocabulary.
    drawn_kind = native_chart_kind(node) if tag == "chart" else None
    column_chart = drawn_kind is not None and chart_type in NATIVE_COLUMN_CHART_TYPES

    fmt = node.attrs.get("fmt")
    # `right-fmt` is the right axis' own reading on a combo, the same
    # vocabulary, so a typo in it names itself the same way.
    kpi_vocabulary = tag == "kpi" or drawn_kind is not None
    for attr, given in (
        ("fmt", fmt if kpi_vocabulary else None),
        ("right-fmt", node.attrs.get("right-fmt") if column_chart else None),
        ("x-fmt", node.attrs.get("x-fmt") if drawn_kind == "scatter" else None),
        ("size-fmt", node.attrs.get("size-fmt") if drawn_kind == "scatter" else None),
    ):
        if given and given not in VALID_KPI_FORMATS:
            errors.append(
                CompilationError(
                    element=element_ref,
                    attr=attr,
                    message=(f"unknown {attr} '{given}', valid: {', '.join(sorted(VALID_KPI_FORMATS))}"),
                )
            )
    if drawn_kind in NATIVE_CHART_ATTRS:
        _validate_native_chart_attrs(node, drawn_kind, element_ref, errors)
        if drawn_kind == "scatter" and len(_csv_list(node.attrs.get("y"))) != 1:
            errors.append(
                CompilationError(
                    element=element_ref, attr="y", message="Scatter and bubble charts need one numeric `y` column."
                )
            )
    elif tag == "chart" and node.attrs.get("stack-total", "false").strip().lower() != "false":
        # A chart the kit does not draw reads no kit attribute, so a total asked of
        # one would print nothing and say nothing. A generated bar becomes native
        # once it names its columns; a pill list, a tile or a gauge has no stack.
        generated_bar = (
            NATIVE_COLUMN_CHART_TYPES.get(chart_type or "") == "bar" and node.attrs.get("variant") != "pills"
        )
        errors.append(
            CompilationError(
                element=element_ref,
                attr="stack-total",
                message=(
                    "`stack-total` draws on a native stacked bar: name its `x`, `y` and `series` columns, "
                    "or remove it and keep the totals in `request`."
                    if generated_bar
                    else '`stack-total` prints the totals of a native stacked bar (`type="stacked-bar"` with `x`, '
                    "`y` and `series`); remove it from this chart."
                ),
            )
        )
    if tag == "chart":
        if node.attrs.get("type") == "treemap" and (node.attrs.get("path") or node.attrs.get("x")):
            if len(_csv_list(node.attrs.get("y"))) != 1:
                errors.append(
                    CompilationError(
                        element=element_ref, attr="y", message="Treemaps need exactly one numeric y column."
                    )
                )
            path = node.attrs.get("path")
            if path is not None and (not _csv_list(path) or any(not part.strip() for part in path.split(","))):
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="path",
                        message="Treemap path needs a CSV of nonempty hierarchy columns.",
                    )
                )
            if path and (node.attrs.get("x") or node.attrs.get("series")):
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="path",
                        message="Use path for the hierarchy, or x with optional series, not both.",
                    )
                )
            if not path and any(len(_csv_list(node.attrs.get(attr))) > 1 for attr in ("x", "series")):
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="x",
                        message="Treemap x and series each name one column; use path for multiple hierarchy levels.",
                    )
                )
        if node.attrs.get("type") == "waterfall" and node.attrs.get("x") and node.attrs.get("y"):
            chart_type = node.attrs["type"]
            for attr in ("x", "y"):
                if len(_csv_list(node.attrs.get(attr))) != 1:
                    errors.append(
                        CompilationError(
                            element=element_ref,
                            attr=attr,
                            message=f"{chart_type} charts need exactly one {attr} column.",
                        )
                    )
            if node.attrs.get("series"):
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="series",
                        message=f"{chart_type} charts preserve each source row; omit series.",
                    )
                )
            if chart_type == "waterfall" and len(_csv_list(node.attrs.get("role"))) > 1:
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="role",
                        message="Waterfall role names one column containing delta, total or subtotal.",
                    )
                )
        if node.attrs.get("facet"):
            if NATIVE_CARTESIAN_CHART_TYPES.get(node.attrs.get("type", "")) in {"bar", "line"} and (
                not node.attrs.get("x") or not node.attrs.get("y")
            ):
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="facet",
                        message="Faceted bar and line charts need explicit x and y columns for consistent panel roles.",
                    )
                )
            if drawn_kind not in {"bar", "line", "scatter"}:
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="facet",
                        message="Facets support native bar, line, scatter and bubble charts.",
                    )
                )
            if node.attrs.get("top") not in (None, "", "0"):
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="top",
                        message="Facets currently compare all series; omit top or use top=0.",
                    )
                )
        if "facet-columns" in node.attrs:
            value = node.attrs["facet-columns"]
            if not node.attrs.get("facet") or value not in {"1", "2", "3", "4"}:
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="facet-columns",
                        message="facet-columns needs a facet and an integer from 1 to 4.",
                    )
                )
        interval = node.attrs.get("interval")
        if interval or any(node.attrs.get(c) for c in ("lower", "upper", "interval-label")):
            stacked = (
                drawn_kind == "bar"
                and node.attrs.get(
                    "mode", "stacked" if node.attrs.get("type", "").startswith("stacked-") else "grouped"
                )
                in {"stacked", "stacked-100"}
            ) or (drawn_kind == "line" and node.attrs.get("stacked") in {"", "true"})
            if (
                interval not in VALID_CHART_INTERVALS
                or drawn_kind not in {"bar", "line"}
                or stacked
                or len(_csv_list(node.attrs.get("y"))) != 1
            ):
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="interval",
                        message="Intervals need an unstacked bar or line chart with one explicit `y` column and interval=band or error.",
                    )
                )
            if interval == "band" and node.attrs.get("step") in {"", "true", "after"}:
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="interval",
                        message="Interval bands currently need a continuous line; use interval=error with stepped lines.",
                    )
                )
            if interval == "band" and drawn_kind != "line":
                errors.append(
                    CompilationError(
                        element=element_ref,
                        attr="interval",
                        message="A continuous interval band needs a line chart; use interval=error on bars.",
                    )
                )
            for bound in ("lower", "upper"):
                if not node.attrs.get(bound):
                    errors.append(
                        CompilationError(
                            element=element_ref, attr=bound, message=f"Intervals need the `{bound}` column."
                        )
                    )
    # Every card, not just `<chart>`: an annotation written on a `<data-table>`
    # or a `<kpi>` is neither validated nor rendered anywhere, so leaving the
    # scan behind the chart guard made it the silent no-op the scan exists to
    # refuse. `drawn_kind` is None off a chart, which says exactly that.
    _validate_chart_annotations(node, drawn_kind, element_ref, errors)
    # On a map chart, fmt declares the percent scale for the deterministic
    # template; a typo would silently no-op and the card would quietly take
    # the LLM path instead of the declared deterministic one. The template
    # opt-out is equally typo-prone in the other direction: template="of"
    # would silently ENABLE the template and ignore the author's styling
    # prose, so its value is validated too.
    if (
        fmt
        and tag == "chart"
        and node.attrs.get("type") == "map"
        and drawn_kind != "map"
        and fmt not in VALID_MAP_CHART_FORMATS
    ):
        errors.append(
            CompilationError(
                element=element_ref,
                attr="fmt",
                message=(f"unknown map chart format '{fmt}', valid: {', '.join(sorted(VALID_MAP_CHART_FORMATS))}"),
            )
        )
    template = node.attrs.get("template")
    if (
        template
        and tag == "chart"
        and node.attrs.get("type") == "map"
        and drawn_kind != "map"
        and template.strip().lower() != "off"
    ):
        errors.append(
            CompilationError(
                element=element_ref,
                attr="template",
                message=(f"unknown template value '{template}', valid: off (omit the attribute for the default)"),
            )
        )

    if tag == "chart" and chart_type == "gauge":
        _validate_gauge_range(node, element_ref, errors)

    size = node.attrs.get("size")
    if size and tag in ("kpi", "kpis") and size not in VALID_KPI_SIZES:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="size",
                message=(f"unknown size '{size}', valid: {', '.join(sorted(VALID_KPI_SIZES))}"),
            )
        )

    # `<chart type="kpi|gauge">` may omit `col` — the frontend falls back to the
    # unambiguous single-column dataset. A `<kpi>` inside a strip cannot: many
    # children read one row, so there is nothing unambiguous to fall back to.
    if tag == "kpi" and not node.attrs.get("col"):
        errors.append(
            CompilationError(
                element=element_ref,
                attr="col",
                message="<kpi> missing required `col` attribute",
            )
        )

    if tag == "kpi":
        _validate_kpi_sparkline(node, element_ref, query_names, errors)
        _validate_kpi_target(node, element_ref, errors)
        _validate_kpi_share(node, element_ref, errors)

    # A chart the kit draws has its `color-by` checked with its other enums.
    color_by = node.attrs.get("color-by")
    if color_by and tag == "chart" and drawn_kind is None and color_by not in VALID_COLOR_BY:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="color-by",
                message=(f"unknown color-by '{color_by}', valid: {', '.join(sorted(VALID_COLOR_BY))}"),
            )
        )

    value_color = node.attrs.get("value-color")
    if value_color and tag == "kpi" and value_color not in VALID_KPI_VALUE_COLORS:
        errors.append(
            CompilationError(
                element=element_ref,
                attr="value-color",
                message=(f"unknown value-color '{value_color}', valid: {', '.join(sorted(VALID_KPI_VALUE_COLORS))}"),
            )
        )

    # Stamp node.start_line onto any errors appended for this node that lacked a line number
    if node.start_line is not None:
        for err in errors[before_err_count:]:
            if err.start_line is None:
                err.start_line = node.start_line

    for child in node.children:
        _validate_card_sources(
            child,
            query_names,
            errors,
            parent_missing_source=own_missing_source if tag == "kpis" else None,
        )


def _validate_tables(node: DotNode, errors: list[CompilationError]) -> None:
    """A <data-table>'s attributes, children and formulas, checked before any query runs."""
    if node.tag == "data-table":
        element = f'data-table[source="{node.attrs.get("source", "")}"]'
        for message in table_markup_errors(node):
            errors.append(CompilationError(element=element, message=message, start_line=node.start_line))
        return
    for child in node.children:
        _validate_tables(child, errors)


def _validate_filter_bar_scopes(
    node: DotNode,
    params: dict[str, DotParam],
    errors: list[CompilationError],
    section: str | None = None,
) -> None:
    """Control references must point at declared filters: `<filter-bar filters>`,
    inline `<control for>`, and chart `view-*` bindings. Without this a typo
    renders a control (or chart binding) that silently does nothing — the
    self-correction signal the agent needs. Inside a `<section>`, names resolve
    against its own filters first, then file-level — the visibility queries get."""
    if node.tag == "section":
        sid = node.attrs.get("id")
        if sid and any(p.section == sid for p in params.values()):
            section = sid
    filter_names = set(visible_params(params, section))

    def _check(ref: str, element: str, attr: str, kind: str) -> None:
        if not ref or ref in filter_names:
            return
        matches = get_close_matches(ref, sorted(filter_names), n=1, cutoff=0.5)
        suggestion = matches[0] if matches else None
        msg = f"{kind} references undefined filter '{ref}'"
        if suggestion:
            msg += f" — Did you mean '{suggestion}'?"
        errors.append(
            CompilationError(
                element=element,
                attr=attr,
                message=msg,
                start_line=node.start_line,
                code="ERR-FILTER-REF",
                suggestion=suggestion,
                fix=(
                    f"Use '{suggestion}' instead of '{ref}'."
                    if suggestion
                    else f'Declare <filter name="{ref}" ... /> in <head>.'
                ),
            )
        )

    if node.tag == "filter-bar":
        raw = node.attrs.get("filters")
        if raw:
            for name in (n.strip() for n in raw.split(",")):
                _check(name, "filter-bar", "filters", "filter-bar")
        sticky = node.attrs.get("sticky")
        if sticky is not None and sticky.strip().lower() in VALID_CHART_BOOLEAN:
            node.attrs["sticky"] = sticky.strip().lower()
        elif sticky is not None:
            errors.append(
                CompilationError(
                    element="filter-bar",
                    attr="sticky",
                    message=f"unknown sticky '{sticky}', valid: {_valid_values(VALID_CHART_BOOLEAN)}",
                )
            )
    elif node.tag == "control":
        _check(node.attrs.get("for") or node.attrs.get("name") or "", "control", "for", "<control>")

    for attr in VIEW_BINDING_ATTRS:
        ref = node.attrs.get(attr)
        if ref:
            _check(ref, node.tag, attr, attr)

    for child in node.children:
        _validate_filter_bar_scopes(child, params, errors, section)


def _validate_filter_option_queries(
    params: dict[str, DotParam],
    query_names: set[str],
    errors: list[CompilationError],
) -> None:
    """Filters referencing a query via `options-query=` must name a real query."""
    for pname, pdef in params.items():
        oq = getattr(pdef, "options_query", None)
        if oq and oq not in query_names:
            matches = get_close_matches(oq, sorted(query_names), n=1, cutoff=0.5)
            suggestion = matches[0] if matches else None
            msg = f"filter '{pname}' options-query references undefined query '{oq}'"
            if suggestion:
                msg += f" — Did you mean '{suggestion}'?"
            errors.append(
                CompilationError(
                    element=f'filter[name="{pname}"]',
                    attr="options-query",
                    message=msg,
                    code="ERR-QUERY-REF",
                    suggestion=suggestion,
                    fix=(
                        f'Change options-query="{oq}" to options-query="{suggestion}".'
                        if suggestion
                        else f'Declare <query name="{oq}" ...> in <head>.'
                    ),
                )
            )


def _validate_query_inputs(
    queries: list[DotQuery],
    query_names: set[str],
    errors: list[CompilationError],
) -> None:
    for q in queries:
        for inp in q.inputs:
            if inp not in query_names:
                matches = get_close_matches(inp, sorted(query_names), n=1, cutoff=0.5)
                suggestion = matches[0] if matches else None
                msg = f"query '{q.name}' depends on undefined query '{inp}'"
                if suggestion:
                    msg += f" — Did you mean '{suggestion}'?"
                errors.append(
                    CompilationError(
                        element=f'query[name="{q.name}"]',
                        attr="inputs",
                        message=msg,
                        start_line=q.start_line,
                        code="ERR-QUERY-REF",
                        suggestion=suggestion,
                        fix=(
                            f"Use '{suggestion}' in inputs= instead of '{inp}'."
                            if suggestion
                            else f'Declare <query name="{inp}" ...> in <head>.'
                        ),
                    )
                )


def _validate_query_cycles(
    queries: list[DotQuery],
    errors: list[CompilationError],
) -> None:
    adjacency: dict[str, list[str]] = {q.name: list(q.inputs) for q in queries}
    visited: set[str] = set()
    in_stack: set[str] = set()

    def _dfs(name: str) -> bool:
        if name in in_stack:
            return True
        if name in visited:
            return False
        visited.add(name)
        in_stack.add(name)
        for dep in adjacency.get(name, []):
            if _dfs(dep):
                return True
        in_stack.discard(name)
        return False

    for q in queries:
        if _dfs(q.name):
            errors.append(
                CompilationError(
                    element=f'query[name="{q.name}"]',
                    message=f"query dependency cycle detected involving '{q.name}'",
                    start_line=q.start_line,
                )
            )
            break


def _validate_query_uses_skips(
    queries: list[DotQuery],
    params: dict[str, DotParam],
    errors: list[CompilationError],
) -> None:
    """`<query uses="filter:col">` and `skips="filter"` must name real filters."""
    for q in queries:
        filter_names = set(visible_params(params, q.section))
        for token in q.uses:
            fname = token.split(":", 1)[0].strip()
            if fname and fname not in filter_names:
                matches = get_close_matches(fname, sorted(filter_names), n=1, cutoff=0.5)
                suggestion = matches[0] if matches else None
                msg = f"query '{q.name}' uses undeclared filter '{fname}'"
                if suggestion:
                    msg += f" — Did you mean '{suggestion}'?"
                errors.append(
                    CompilationError(
                        element=f'query[name="{q.name}"]',
                        attr="uses",
                        message=msg,
                        start_line=q.start_line,
                        code="ERR-FILTER-REF",
                        suggestion=suggestion,
                        fix=(
                            f"Use '{suggestion}' in uses= instead of '{fname}'."
                            if suggestion
                            else f'Declare <filter name="{fname}" ... /> in <head>.'
                        ),
                    )
                )
        for fname in q.skips:
            if fname and fname not in filter_names:
                matches = get_close_matches(fname, sorted(filter_names), n=1, cutoff=0.5)
                suggestion = matches[0] if matches else None
                msg = f"query '{q.name}' skips undeclared filter '{fname}'"
                if suggestion:
                    msg += f" — Did you mean '{suggestion}'?"
                errors.append(
                    CompilationError(
                        element=f'query[name="{q.name}"]',
                        attr="skips",
                        message=msg,
                        start_line=q.start_line,
                        code="ERR-FILTER-REF",
                        suggestion=suggestion,
                        fix=(
                            f"Use '{suggestion}' in skips= instead of '{fname}'."
                            if suggestion
                            else f'Declare <filter name="{fname}" ... /> in <head>.'
                        ),
                    )
                )


# ── Small helpers ────────────────────────────────────────────────────


def _csv_list(val: str | None) -> list[str]:
    if not val:
        return []
    return list(dict.fromkeys(v.strip() for v in val.split(",") if v.strip()))


def _bool_attr(val: Any) -> bool:
    """HTML boolean-attr coercion. Present empty strings (`<tag search>`) are True.

    Whitespace-tolerant: hand-edited HTML like `content=" false "` should
    coerce to False, matching the unpadded form.
    """
    if val is None:
        return False
    if isinstance(val, bool):
        return val
    if isinstance(val, str):
        return val.strip().lower() not in ("", "false", "0", "no", "off")
    return bool(val)
