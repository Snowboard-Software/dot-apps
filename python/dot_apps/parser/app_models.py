"""Pydantic models for the Dot app AST and compiled output.

Defines the contract between parser, compiler, and frontend renderer.
See docs/dot-app-builder-architecture-v2.1.md for the full spec.
"""

from __future__ import annotations

import math
from datetime import datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field, ValidationInfo, field_validator

from dot_apps.parser.app_errors import CompileError
from dot_apps.params.model import CanonicalParam


# ── AST: parsed from .app ─────────────────────────────────────────


class DotTheme(BaseModel):
    preset: Optional[str] = None
    color: Optional[str] = None  # hex color for primary theme, e.g. "#0EA5E9"
    space: Optional[int] = None  # density level 1 (compact) … 5 (airy); default 3
    style: Optional[str] = None  # legacy named presets ("Nova"…"Mira"); superseded by `space`
    radius: Optional[float] = None  # border radius in rem
    base: Optional[str] = None  # base color palette: "stone", "neutral", "zinc", "slate", "gray"
    font: Optional[str] = None  # font family: "Inter", "IBM Plex Serif", "IBM Plex Mono"
    card_style: Optional[str] = Field(
        default=None, alias="card-style"
    )  # "filled" (default — muted surface, no border), "bordered", or "transparent" (no surface or border)
    title_size: Optional[str] = Field(
        default=None, alias="title-size"
    )  # "sm" (default, compact uppercase), "md", or "lg"
    inherit_org_brand: bool = False
    ui: dict[str, Any] = Field(default_factory=dict)
    viz: dict[str, Any] = Field(default_factory=dict)

    model_config = {"populate_by_name": True}


class DotParam(CanonicalParam):
    """App-level filter declaration.

    Subclass of `CanonicalParam` — behavior and core fields come from
    the canonical model; `DotParam` adds two `.app`-only fields needed
    for v2 auto-threading:

    - `column`: target column for compile-time threading. When set, the
      compiler weaves this filter into every query whose lead-table has
      this column, using the canonical type's NULL-guard idiom. Defaults
      to the filter's `name` when unset.
    - `options_query`: name of a same-app query that supplies dropdown
      options. Distinct from `options_from` (v1, same meaning) — kept as
      a separate field so the v2 parser can preserve authoring intent
      without upgrading every call site at once.
    """

    column: Optional[str] = None
    # Rendered control chrome, orthogonal to the canonical value `type`:
    # "segmented" | "slider" | "pills" | None (default per type). The frontend
    # filter bar reads this to pick the widget; SQL threading ignores it.
    widget: Optional[str] = None
    # "data" (default): the filter re-queries the DAG, like every filter today.
    # "view": a client-side display control — never threaded into SQL, never
    # re-queries; its value flows to charts/components that bind it (e.g.
    # `<chart view-scale="…">`) and to `dot.view`/`dot.onView`. One view control
    # can drive many charts at once, restyled instantly via Plotly.react.
    scope: str = "data"
    # Conditional disable: `disabled-when="other=v1,v2"` (disabled when control
    # `other`'s value is in the list) or `other!=v"` (disabled unless equal).
    # The frontend greys the control + ignores input while the condition holds —
    # e.g. a Scale control `disabled-when="basis!=Raw"` (% change / rebase force a
    # linear axis, so log is moot). Display-only; never affects SQL.
    disabled_when: Optional[str] = None
    options_query: Optional[str] = None
    # `<section>` id this filter was declared in; None = file-level. Stored in
    # `config.params` under the qualified key `"{section}.{name}"`; `name` stays the bare name SQL sees.
    section: Optional[str] = None
    # Single-token `options="col"` means "auto-synthesize SELECT DISTINCT col"
    # on the filter's lead-table (or file-level <meta> as legacy fallback).
    # Captured here; the compiler builds the synthetic query at materialize
    # time and sets `options_query` to it.
    options_column: Optional[str] = None
    # Per-filter `lead-table=` — the table the auto-synthesized options query
    # selects from. New in the per-filter resolution model. Falls back to
    # `DotDocument.default_lead_table` (file-level `<meta name="lead-table">`)
    # for back-compat with apps authored before this attribute existed.
    lead_table: Optional[str] = None
    # Standalone OSS fields: catalog-free option synthesis & file uploads
    table: Optional[str] = None
    model: Optional[str] = None
    source: Optional[str] = None
    connection: Optional[str] = None
    accept: Optional[str] = None
    # Server-enforced viewer RLS scope: when True, client-supplied param_values
    # cannot override `default`. Viewer-token defaults (`${user_email}`, `${attr.*}`)
    # are enforced by default unless the author opts in with `editable="true"`.
    enforced: bool = False
    editable: bool = False


class DotConfig(BaseModel):
    theme: DotTheme = Field(default_factory=DotTheme)
    params: dict[str, DotParam] = Field(default_factory=dict)
    auto_cross_filter: bool = True  # off-switch via `<meta name="auto-cross-filter" content="false">`


class DotQuery(BaseModel):
    name: str
    # Detail queries compile with the app but execute only when selected by
    # dot.query, or when an ordinary query/filter needs them as an input.
    on_demand: bool = False
    # sql | python | api | data
    # Request-form (Phase 2): sql_request | dbt_sl_request. Body for these
    # is a natural-language prompt.
    kind: str = "sql"
    # Preserve an explicitly declared semantic query type even when it shares
    # the sql_request compile/runtime machinery. This is a build contract: a
    # `type="looker"` query must resolve to Looker, and `type="malloy"` to
    # Malloy. None means the author used the generic SQL request form.
    declared_query_type: Optional[str] = None
    body: str = ""
    # External reusable query file path (`<query name="..." type="raw-sql|malloy|python" src="queries/rev.sql"/>`).
    src: Optional[str] = None
    # Runtime resolution error when loading an external `src=` file (kept off wire).
    src_error: Optional[str] = Field(default=None, exclude=True)
    params: list[str] = Field(default_factory=list)
    inputs: list[str] = Field(default_factory=list)
    connection: Optional[str] = None
    # Standalone OSS fields for literal Malloy (`type="malloy"`) and action triggers
    model: Optional[str] = None
    source: Optional[str] = None
    trigger: Optional[str] = None
    # Explicit opt-in for `<query type="python">` to execute on truncated upstream inputs
    allow_truncated: bool = False
    # Authored `type="..."` attribute before normalization (kept off wire; used by --dot-cloud lint)
    raw_type: Optional[str] = Field(default=None, exclude=True)
    # Required for request-form queries — scopes the LLM-generated template.
    lead_table: Optional[str] = None
    # v2 auto-threading overrides. `uses` is a list of tokens like
    # `"period"` (use that filter against its default `column`) or
    # `"period:updated_at"` (use that filter against `updated_at` in
    # THIS query only). Empty list (the default) means "use every
    # file-level filter whose target column exists on this query's
    # lead-table" — compiler resolves at materialize time. `skips` is
    # an explicit opt-out allowlist of filter names.
    uses: list[str] = Field(default_factory=list)
    skips: list[str] = Field(default_factory=list)
    # `<section>` id this query was declared in; None = file-level. Sees its section's
    # filters on top of the file-level ones; re-runs alone on that section's changes.
    section: Optional[str] = None
    # Column aliases the compiled SELECT must emit. Derived from card
    # markup: `<kpi col=>` attrs + `{{query.col}}` text interpolations
    # that reference this query + `<data-table>` `<column>` reads (only
    # when nothing else reads the query whole). Post-compile asserts the
    # emitted SELECT alias set equals this (case-insensitive). Empty list =
    # no enforcement (charts and auto tables consume all columns).
    required_columns: list[str] = Field(default_factory=list)
    # Source line range in the .app file (1-indexed, inclusive). Populated
    # by parse_dot_html when the HTML parser preserves positions; used by
    # the repair-loop controller to point agents at the exact block to
    # edit via edit_file. None when position capture isn't available.
    start_line: Optional[int] = None
    body_start_line: Optional[int] = Field(default=None, exclude=True)
    end_line: Optional[int] = None


class DotNode(BaseModel):
    # Structural-path id (e.g. "body/0/2:style") assigned by the parser.
    # Stable across in-place rebuilds, so the frontend keys vnodes by
    # identity rather than list index — letting edited <style>/<script>
    # reconcile instead of going stale. None for nodes built outside the
    # parser (frontend falls back to the list index for those).
    id: Optional[str] = None
    tag: str
    attrs: dict[str, str] = Field(default_factory=dict)
    children: list[DotNode] = Field(default_factory=list)
    text: Optional[str] = None
    start_line: Optional[int] = Field(default=None, exclude=True)


class DotDocument(BaseModel):
    title: str = ""
    description: str = ""
    category: str = ""
    owner: str = ""
    default_connection: str = ""
    # File-level `<meta name="lead-table">` default. Per-query `lead-table=`
    # overrides; empty string = no file-level default (multi-source dashboard).
    default_lead_table: str = ""
    default_model: str = ""
    refresh: str = ""
    config: DotConfig = Field(default_factory=DotConfig)
    queries: list[DotQuery] = Field(default_factory=list)
    body: DotNode = Field(default_factory=lambda: DotNode(tag="body"))

    @property
    def options_query_names(self) -> set[str]:
        """Query names referenced by any filter's `options-query=`.

        Used by the compiler to exclude options-backing queries from
        auto-threading. Computed on each access (O(filters) — cheap).
        """
        return {p.options_query for p in self.config.params.values() if p.options_query}

    @property
    def has_sections(self) -> bool:
        """True when any filter is section-scoped; sectionless apps take the untouched pre-section paths."""
        return any(p.section for p in self.config.params.values())


def visible_params(params: dict[str, DotParam], section: Optional[str]) -> dict[str, DotParam]:
    """The filters a query in `section` sees, by bare name: file-level plus the section's
    own (shadowing same-named file-level ones); other sections' filters are never visible."""
    visible = {name: p for name, p in params.items() if p.section is None}
    if section:
        for p in params.values():
            if p.section == section and p.name:
                visible[p.name] = p
    return visible


# ── Compiled output: returned by the API ─────────────────────────────


class ColumnDef(BaseModel):
    name: str
    type: str = "text"


class DatasetResult(BaseModel):
    query_name: str
    status: str = "pending"  # pending | running | completed | failed
    columns: list[ColumnDef] = Field(default_factory=list)
    rows: list[dict[str, Any]] = Field(default_factory=list)
    row_count: int = 0
    # Returned rows are bounded. row_count is the number observed by the
    # executor, not a COUNT(*) or a promise about the entire source table.
    # None means an older/opaque producer did not establish completeness.
    row_limit: Optional[int] = None
    truncated: Optional[bool] = None
    incomplete_inputs: list[str] = Field(default_factory=list)
    execution_time_ms: int = 0
    # Human-readable error string, kept for backward compat with callers that
    # render errors directly. New call sites should set `compile_error` with
    # structured data as well; the repair-loop controller routes off kind.
    error: Optional[str] = None
    # Structured error surface for the closed-loop verify→repair pipeline.
    # None when the query succeeded or when the failure predates Phase 1 of
    # the 90%-first-try initiative.
    compile_error: Optional["CompileError"] = None
    # The technical/compiled query that actually ran — SQL for sql/sql_request
    # kinds (param values already interpolated so it's directly executable).
    # Adapter-agnostic by design: a future Looker or dbt executor can set this
    # to the SQL Looker emits / dbt compiles, and the Query pane renders it
    # without caring which backend produced it. None when the query kind has
    # no meaningful compiled representation (e.g. python, api, static data).
    compiled_query: Optional[str] = None
    # The warehouse SQL a semantic query compiled to (Malloy), shown beside it in the Source pane,
    # and the language of the query that compiled to it, which an undeclared query does not state.
    warehouse_sql: Optional[str] = None
    query_language: Optional[str] = None
    # When these rows were computed. Set when served from the per-query memo;
    # None on a fresh execution (= just now). Feeds the "data as of" UI.
    computed_at: Optional[str] = None
    # Where this result came from, for speed telemetry: executed | memo | stale | skipped.
    served_from: Optional[str] = None
    # Start offset (ms) relative to the start of the DAG run (for waterfall visualization).
    started_offset_ms: Optional[int] = None
    # Dev-only captured stdout from `<query type="python">` for the in-browser Query Inspector.
    stdout: Optional[str] = None
    # Shown before or instead of this run's own result. "revalidating": this viewer's expired
    # result for the same key, sent first while the query runs again (the member page only).
    # "fallback": the last good result, served because running the query again failed.
    # None: this run's own result.
    stale: Optional[Literal["revalidating", "fallback"]] = None
    # A digest of the gated statement and the connection identity this result was read
    # under (memo entries the member page wrote). Kept off the wire.
    gate_sha: Optional[str] = Field(default=None, exclude=True)
    # Deterministic Plotly JSON figure returned by `<query type="python">` via `save_figure(...)`.
    figure: Optional[dict[str, Any]] = None
    # Optional confirmation/status message returned by an action query.
    message: Optional[str] = None

    @field_validator("rows", mode="before")
    @classmethod
    def _null_out_pandas_na(cls, rows: Any) -> Any:
        """Producers pass raw df.to_dict("records"); NaT/NA/NaN cells would
        crash model_dump(mode="json"), so map them to None up front."""
        if not isinstance(rows, list):
            return rows
        import pandas as pd

        nat, na = pd.NaT, pd.NA
        for row in rows:
            if isinstance(row, dict):
                for key, value in row.items():
                    if value is nat or value is na or (isinstance(value, float) and not math.isfinite(value)):
                        row[key] = None
        return rows


class ArtifactResult(BaseModel):
    card_id: str
    status: str = "pending"  # pending | compiled | failed
    kind: str = "table"  # plotly | html | table
    output: Any = None  # Plotly JSON dict or sanitized HTML string
    # Set when status=="compiled" but there's nothing to render: "no_rows"
    # (query ran, 0 rows) or "no_dataset" (no source bound / it didn't run).
    # Lets the UI say "no data for these filters" instead of a failure/rebuild
    # CTA — the ENG-917/934 misdiagnosis where empty looked broken.
    empty_reason: Optional[str] = None
    code: Optional[str] = None
    signature: str = ""
    error: Optional[str] = None
    # "access_denied" when status=="failed" because the viewer may not read the
    # card's source: the UI shows `error` muted, as an answer rather than a
    # breakage (ENG-920).
    error_kind: Optional[str] = None
    # Pre-rendered SVG for instant chart display without client-side Plotly.js.
    # Frontend shows this immediately, then hydrates with interactive Plotly.
    svg: Optional[str] = None
    # Tier-1 chart-spec identity (plotly only) — lets a process-global cache
    # hit re-persist cards/{id}.json into a fresh build's artifact dir.
    spec_sig: str = ""
    viz_type: str = ""
    chart_identity: Optional[dict[str, Any]] = None

    @field_validator("output")
    @classmethod
    def _normalize_plotly_output(cls, output: Any, info: ValidationInfo) -> Any:
        """Make Plotly's NumPy/pandas-rich representation JSON-safe once.

        The model itself carries a wire/storage-safe invariant, so repeated
        dumps do not redo the conversion. Tables stay on Pydantic's native
        path and pay no normalization cost.
        """
        if info.data.get("kind") != "plotly" or output is None:
            return output

        # Keep the broad AST model module dependency-light for non-chart work.
        from dot_apps.parser.json_utils import to_jsonable

        return to_jsonable(output)


class CompilationError(BaseModel):
    element: Optional[str] = None
    attr: Optional[str] = None
    message: str = ""
    # Source line range (1-indexed, inclusive) when known.
    start_line: Optional[int] = None
    end_line: Optional[int] = None
    # Structured agent-readable diagnostic metadata.
    code: Optional[str] = None
    suggestion: Optional[str] = None
    fix: Optional[str] = None


class CompiledApp(BaseModel):
    document: DotDocument
    datasets: dict[str, DatasetResult] = Field(default_factory=dict)
    artifacts: dict[str, ArtifactResult] = Field(default_factory=dict)
    errors: list[CompilationError] = Field(default_factory=list)
    created_at: Optional[datetime] = None
    modified_at: Optional[datetime] = None


# ── Storage metadata (derived from file system, not stored separately) ──


class AppMeta(BaseModel):
    """Metadata about an app file, derived from the file system and
    the parsed .app content.  Used by the list endpoint."""

    id: str  # slug-based ID derived from file path
    title: str = ""
    description: str = ""  # first <p> text from body, if any
    owner: str = ""
    path: str = ""  # relative path within data/{org_id}/apps/
    shared: bool = False
    # Lives in the *requesting* user's personal dir. Grouping key for the apps
    # page ("My Apps" vs the admin-only "Other users' apps") — location-based,
    # unlike `owner`, which is the authored attribute inside the file.
    is_mine: bool = False
    card_count: int = 0  # number of dot-chart-card + dot-table-card elements
    theme: str = ""  # preset name from config
    view_groups: list[str] = Field(default_factory=list)  # groups with view access (from folder perms)
    # An input to `can_edit`, not the answer. Kept off the wire so no client
    # can mistake it for one.
    folder_can_edit: bool = Field(default=False, exclude=True)
    can_edit: bool = True  # whether the requesting user may edit (app_permissions.can_edit_app)
    can_move_to_personal: bool = False  # whether the requester may move the app into their personal folder
    created_at: Optional[datetime] = None
    modified_at: Optional[datetime] = None
    # Governance enrichment (ENG-1297) — filled by the list endpoint from the
    # views/lifecycle side stores, never derived from the file itself.
    views: int = 0
    unique_viewers: int = 0
    last_viewed_at: Optional[datetime] = None
    archived: bool = False
    archived_at: Optional[str] = None
    archived_by: str = ""
    archived_reason: str = ""
    archives_in_days: Optional[int] = None  # None = not on an auto-archive path


# ── Manifest for artifact caching ────────────────────────────────────


class ArtifactManifestEntry(BaseModel):
    file: str
    kind: str  # plotly | html | table
    signature: str = ""
    compiled_at: Optional[str] = None


class QueryManifestEntry(BaseModel):
    """Manifest entry for a compiled request-form query template.

    Written to `{app_id}.artifacts/_manifest.json` under `.queries[{query_name}]`
    when a `application/sql+request` (or other `+request`) query is compiled.

    The compiled SQL/spec lives on disk (`queries/{query_name}.sql` etc.);
    this entry tracks its signature so the next render can skip the LLM
    call when inputs haven't changed.
    """

    file: str  # e.g. "queries/monthly_revenue.sql"
    kind: str  # sql_request | dbt_sl_request
    signature: str = ""
    compiled_at: Optional[str] = None
    lead_table: Optional[str] = None
    # sqlglot dialect of the connection the template was compiled against.
    # Render compares it to the live lead-table connection's dialect and surfaces
    # a rebuild CTA on drift, so a lead table re-pointed to a different-dialect
    # warehouse can't silently run stale-dialect SQL (no source change ⇒ no
    # source-ahead rebuild). Empty/unknown on either side ⇒ fail open.
    connection_dialect: Optional[str] = None
    # Params declared or inferred at compile time — persisted so renders
    # can populate the filter bar without a fresh LLM call.
    inferred_params: list[dict[str, Any]] = Field(default_factory=list)


class ArtifactManifest(BaseModel):
    """Unified per-app manifest covering both cards and queries.

    `entries` is the legacy card-only map; `cards` is the forward-looking
    alias. Both point at the same data during the Phase 2 transition.
    `queries` holds compiled request-form query templates.
    """

    entries: dict[str, ArtifactManifestEntry] = Field(default_factory=dict)
    queries: dict[str, QueryManifestEntry] = Field(default_factory=dict)

    @property
    def cards(self) -> dict[str, ArtifactManifestEntry]:
        """Forward-looking alias for `entries`. Reads only — writes go via `entries`."""
        return self.entries
