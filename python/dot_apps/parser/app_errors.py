"""Structured errors for the app build pipeline.

Every compile / dry-run / lint / execute failure emits a `CompileError`
(not a bare string). The discriminator `kind` lets the repair-loop
controller route on the error class — retriable ones go back to the LLM
with structured context, terminal ones stop the loop with a clear
message to the user.

This is the foundation for the 90% first-try success initiative. The
pipeline stays the same (parse → compile → persist → lint → render); the
error surface gets typed so phases 2-4 can make decisions from it.
"""

from __future__ import annotations

import hashlib
import time
import uuid
from collections.abc import Callable
from typing import Any, Literal

from pydantic import BaseModel, Field

# Discriminator enum. Keep this narrow — every new kind forces a
# classifier and a repair-loop branch, so only add when a real failure
# mode needs different handling than an existing kind.
CompileErrorKind = Literal[
    # Pre-compile gates ────────────────────────────────────────────
    "unknown_lead_table",  # lead_table doesn't exist in catalog
    "connection_not_resolvable",  # no connection for this lead_table
    "connection_mismatch",  # request compile connector differs from runtime/declared connector
    "access_denied",  # user's groups don't intersect table's
    "connection_missing",  # lead_table → connection resolution failed
    "inactive_table",  # query references a loaded-but-inactive table (admin must activate)
    "column_off",  # the request needs columns turned off in the data model; ask for fields that are on
    "field_deactivated",  # Looker query names a field Dot does not have active (rebuild without it, or a modeler activates it)
    # Parse / pre-compile validation ───────────────────────────────
    "parse_error",  # .app HTML didn't parse into DotDocument
    "prose_validation",  # prose/param pre-compile rejection
    "param_default",  # declared default doesn't match param type
    "blocked_resource",  # <script src>/<link href>/image URL points at a CSP-blocked origin
    "missing_asset",  # assets/<file> reference with no matching file in the assets folder
    "unsupported_pattern",  # authoring pattern the platform rejects ({{...}} inside <script>/<style>)
    "filter_misconfigured",  # filter will render empty (no lead-table + no options/options-query)
    "unused_query",  # declared query nothing consumes — advisory, still runs on every refresh
    "chart_replots_spark",  # advisory: chart draws from a query a KPI tile already sparks
    "mixed_spark_strip",  # advisory: <kpis> strip mixes sparked and sparkless tiles — renders ragged
    "view_control_misplaced",  # advisory: page-top view control binds ≤1 chart — reads as a dead button
    "sparkless_kpi_strip",  # advisory: <kpis> strip where no tile sparks — numbers with no trend to judge them by
    "native_chart_prose_ignored",  # advisory: a chart naming its columns is drawn by Dot, its request prose reaches nothing
    "view_transform_ignored",  # advisory: a view-*, scale-toggle or range-selector on a chart Dot draws, which nothing transforms
    "chart_attribute_unknown",  # advisory: an attribute a chart Dot draws does not read, with the one it likely means or the kinds that read it
    "filter_not_placed",  # advisory: a data filter no <filter-bar> covers and no <control> places
    "uses_column_missing",  # advisory: a request query's uses= rebinds a filter to a column its lead table lacks
    "kpi_trend_filter_mismatch",  # advisory: a KPI's number and its trend apply a filter on different columns
    "table_attribute_unknown",  # advisory: a <data-table> attribute the table does not read, with the one it likely means or what the table does instead
    "table_advice",  # advisory: SQL, a script or a result that works around <data-table>, with the native fix
    # Post-compile validation ──────────────────────────────────────
    "syntax_error",  # sqlglot can't parse the emitted SQL
    "no_sql",  # the SQL writer answered in prose (a question, a refusal) instead of writing a query
    "lookup_unresolved",  # a LOOKUP the writer could not resolve to one real column
    "unknown_column",  # EXPLAIN rejected a column ref
    "unknown_table",  # EXPLAIN rejected a table ref
    "ambiguous_join",  # EXPLAIN couldn't disambiguate a join
    # Contract A grammar ───────────────────────────────────────────
    "idiom_violation",  # forbidden pattern: $p = 'All', bare IN $p, etc.
    "param_not_threaded",  # data-dot-params="X" declared but $X not in SQL
    "filter_column",  # a filter guard compares another column than the one the filter is declared on
    "incomplete_rewrite",  # residual $marker after rewrite phases
    "options_shape_invalid",  # options_from query returns wrong column count
    "param_options_type_mismatch",  # options-query produces values incompatible with filter type
    "column_mismatch",  # SELECT aliases don't match `<kpi col=>` / `{{q.c}}` refs
    "semantic_reaggregation",  # outer SQL re-aggregates a non-additive semantic-layer measure
    # Parse/structure ──────────────────────────────────────────────
    "param_mismatch",  # declared but unused, used but undeclared
    "missing_template",  # sql_request query without a compiled file
    "duplicate_card_id",  # two+ cards resolve to the same card_id
    # (no `id=` and same `source=`) — silently
    # overwrites artifacts at build time
    # Render check ─────────────────────────────────────────────────
    "script_unresponsive",  # the rendered app's own <script> never yields; the renderer starved (ENG-1793)
    # Runtime ──────────────────────────────────────────────────────
    "execution_failure",  # query ran but the DB returned an error
    "query_execute",  # alias for execution_failure used in build staging
    "data_source_unavailable",  # connection/auth failure while validating — SQL may be fine, admin must fix creds
    "warehouse_permission",  # the account Dot uses may not read an object the query needs — a grant fixes it, not a rewrite
    "stale_model",  # synced model drifted from the live one — re-authoring aims at a missing target
    "model_unavailable",  # the SQL writer's model provider and its fallback both failed; the SQL may be fine, a later rebuild compiles it
    "target_rewrite_error",  # the environment's warehouse target mapping could not be applied before EXPLAIN
    # Chart pipeline (build-time) ──────────────────────────────────
    "chart_llm",  # build_plotly_chart returned None/garbage after retries
    "chart_execute",  # chart code exec raised a shape-safe error after retries
    # Card-level resolution (build-time) ───────────────────────────
    "kpi_resolution",  # <kpi col="X"> not found in query row columns
    "interpolation",  # {{query.col}} references a column not in the query output
    # Render-time only ─────────────────────────────────────────────
    "shape_drift",  # cached chart code's df-shape contract broken at render
]

# Kinds the LLM can productively retry on. Terminal kinds either require
# user action (connection_not_resolvable, access_denied) or indicate a
# schema/config gap outside the agent's reach.
#
# chart_execute is retriable *during build* (traceback fed back to
# build_plotly_chart); shape_drift is render-only and always terminal
# (the render path never calls an LLM — user/agent must rebuild).
_RETRIABLE_KINDS: frozenset[str] = frozenset(
    {
        "syntax_error",
        "no_sql",
        "lookup_unresolved",
        "unknown_column",
        "unknown_table",
        "ambiguous_join",
        "param_mismatch",
        "idiom_violation",
        "param_not_threaded",
        "filter_column",
        "incomplete_rewrite",
        "options_shape_invalid",
        "param_options_type_mismatch",
        "column_mismatch",
        "semantic_reaggregation",
        "duplicate_card_id",
        "blocked_resource",
        "missing_asset",
        "unsupported_pattern",
        # Build-stage retriables
        "chart_execute",
        "kpi_resolution",
        "interpolation",
    }
)

# Kinds where the world outside the app is wrong, so no rewrite can reach them.
# An allowlist, not the complement of _RETRIABLE_KINDS: most unlisted kinds
# (parse_error, execution_failure, shape_drift…) are repairable by a rewrite.
# Before adding one, check it carries no hint asking the agent to edit the app —
# connection_missing is excluded precisely because its hint says to set
# `connection=` on the query.
_TERMINAL_KINDS: frozenset[str] = frozenset(
    {
        "stale_model",
        "data_source_unavailable",
        "warehouse_permission",
        "target_rewrite_error",
    }
)


# The hint for a `no_sql` error. The writer usually asks about a value the request names but no
# filter delivers, and writing that value into the request would freeze the app at it.
NO_SQL_HINT = (
    "If it asks about a filter's value, that filter does not reach this query: a filter reaches a query only when "
    "its column, or the column `uses=` maps it to, is on the query's lead-table. Make it reach (or write this query "
    "as raw SQL with the filter's $placeholder) rather than writing a value into the request. Otherwise say what "
    "the request leaves open: the table, the column, or a period relative to today."
)


# The hint for a `model_unavailable` error. Not terminal, and not retried inside the build: the failover
# already spent its one attempt per provider, and the breaker either moves the workload to its fallback or
# probes the primary again shortly, so the same source builds a little later.
MODEL_UNAVAILABLE_HINT = (
    "Nothing in the app needs fixing for this. Write the file again unchanged in a minute or two: by then Dot "
    "has either switched to a working provider or the outage has passed. If it still fails the same way, tell "
    "the user Dot's AI provider is having an outage."
)


# The hint for a `field_deactivated` error, wherever the build meets one (ENG-1746).
FIELD_DEACTIVATED_HINT = (
    "Rebuild this query without the deactivated fields, using only fields listed for the explore, without "
    "swapping in one that measures something else; or ask a modeler to activate them on the Model page."
)


class CompileError(BaseModel):
    """Structured error from any stage of the app build pipeline.

    Fields:
      kind:         discriminator; drives controller branching.
      query_name:   which query this error belongs to (None for app-level).
      card_id:      which card this error belongs to (kpi/chart/interpolation scope).
      detail:       one-line human-readable summary ("column 'foo' not found").
      hint:         actionable suggestion ("did you mean 'foo_id'?"). Empty
                    if the classifier couldn't produce one.
      location:     optional (line, col) tuple for editor-style highlighting
                    of SQL. Also used for (start_line, end_line) .app source
                    spans when the parser captures positions. None otherwise.
      context:      arbitrary key/value extras — for telemetry and
                    debugging, never shown to end users. Examples:
                    {"closest_match": "...", "dialect": "postgres"}.
      retry_count:  attempts already made by a retry-loop before giving up.
                    0 for errors surfaced without retries.
      severity:     "error" blocks the build; "warning" surfaces for the
                    agent but doesn't fail the tool result.
    """

    kind: CompileErrorKind
    query_name: str | None = None
    card_id: str | None = None
    detail: str
    hint: str = ""
    location: tuple[int, int] | None = None
    context: dict[str, Any] = Field(default_factory=dict)
    retry_count: int = 0
    severity: Literal["error", "warning"] = "error"

    @property
    def retriable(self) -> bool:
        """True when handing this back to the LLM is likely to help."""
        return self.kind in _RETRIABLE_KINDS

    def format_for_agent(self) -> str:
        """Agent-facing string: `kind | query/card | detail | hint`.

        Designed to be compact enough that a dozen of these fit in a
        single tool-response message without blowing the context window,
        yet specific enough that the LLM knows what to fix.
        """
        parts = [f"[{self.kind}]"]
        if self.query_name:
            parts.append(f"query '{self.query_name}':")
        elif self.card_id:
            parts.append(f"card '{self.card_id}':")
        parts.append(self.detail)
        if self.hint:
            parts.append(f"Hint: {self.hint}")
        if self.retry_count > 0:
            parts.append(f"(after {self.retry_count} retries)")
        return " ".join(parts)

    def format_for_user(self) -> str:
        """End-user-facing string: omits the kind tag and internal context."""
        if self.hint:
            return f"{self.detail} {self.hint}"
        return self.detail


def is_retriable(err: CompileError | None) -> bool:
    return err is not None and err.retriable


# ── Blame: who could have avoided an error ────────────────────────────
#
# Speed telemetry (app_builds.blame, see app/app_perf.py) buckets a build's
# errors by who could have avoided them, so a model's authoring record is not
# charged with the SQL helper's mistakes or a warehouse outage:
#   author_markup  the .app structure the driver model wrote
#   author_data    the data the driver model pointed at (tables, columns, SQL it wrote itself)
#   compiler_sql   SQL the prose-to-SQL helper compiled
#   chart          chart generation
#   environment    nobody's: connections, grants, infrastructure
# A kind missing here counts as `unmapped`; advisory kinds are warnings and are
# never blamed. Read the buckets as a best guess: a transient warehouse error
# on one query lands with that query's SQL, and `column_mismatch` cannot tell
# a helper that ignored a required column from an author who asked for one the
# prose never yields.
_BLAME: dict[str, str] = {
    "parse_error": "author_markup",
    "prose_validation": "author_markup",
    "param_default": "author_markup",
    "blocked_resource": "author_markup",
    "missing_asset": "author_markup",
    "unsupported_pattern": "author_markup",
    "filter_misconfigured": "author_markup",
    "param_mismatch": "author_markup",
    "duplicate_card_id": "author_markup",
    "kpi_resolution": "author_markup",
    "interpolation": "author_markup",
    "missing_template": "author_markup",
    "script_unresponsive": "author_markup",
    "unknown_lead_table": "author_data",
    "connection_mismatch": "author_data",
    "connection_missing": "author_data",
    "inactive_table": "author_data",
    "column_off": "author_data",
    "field_deactivated": "author_data",
    "options_shape_invalid": "author_data",
    "param_options_type_mismatch": "author_data",
    "syntax_error": "compiler_sql",
    # The writer answered in prose. In the lab every case traced to the platform (a filter the compiler
    # dropped, a column contract appended over the request's own list, an outage), not to the author.
    "no_sql": "compiler_sql",
    "lookup_unresolved": "compiler_sql",
    "unknown_column": "compiler_sql",
    "unknown_table": "compiler_sql",
    "ambiguous_join": "compiler_sql",
    "idiom_violation": "compiler_sql",
    "param_not_threaded": "compiler_sql",
    "filter_column": "compiler_sql",
    "incomplete_rewrite": "compiler_sql",
    "column_mismatch": "compiler_sql",
    "semantic_reaggregation": "compiler_sql",
    "query_execute": "compiler_sql",
    "execution_failure": "compiler_sql",
    "chart_llm": "chart",
    "chart_execute": "chart",
    "shape_drift": "chart",
    "connection_not_resolvable": "environment",
    "access_denied": "environment",
    "data_source_unavailable": "environment",
    "warehouse_permission": "environment",
    "stale_model": "environment",
    "model_unavailable": "environment",
    "target_rewrite_error": "environment",
}


def blame_for(error: CompileError, query_kinds: dict[str, str]) -> str:
    """The bucket for one error. `query_kinds` maps each query name of the app to its
    kind: an error about a query's SQL is the helper's only when the helper wrote that
    SQL (`sql_request`); SQL or Python the author wrote is the author's."""
    bucket = _BLAME.get(error.kind, "unmapped")
    if bucket != "compiler_sql":
        return bucket
    if error.kind == "execution_failure" and (not error.query_name or "raw_exception" in error.context):
        # The build itself broke, or the compile call raised: no SQL was at fault.
        return "environment"
    query_kind = query_kinds.get(error.query_name or "")
    return "author_data" if query_kind and query_kind != "sql_request" else "compiler_sql"


def _blocking(errors: list[CompileError]) -> list[CompileError]:
    return [error for error in errors if error.severity == "error"]


def blame_counts(errors: list[CompileError], query_kinds: dict[str, str]) -> dict[str, int]:
    """{bucket: count} over the errors that failed the build."""
    counts: dict[str, int] = {}
    for error in _blocking(errors):
        bucket = blame_for(error, query_kinds)
        counts[bucket] = counts.get(bucket, 0) + 1
    return counts


def error_kind_counts(errors: list[CompileError]) -> dict[str, int]:
    """{kind: count} over the errors that failed the build."""
    counts: dict[str, int] = {}
    for error in _blocking(errors):
        counts[error.kind] = counts.get(error.kind, 0) + 1
    return counts


def error_signature(errors: list[CompileError]) -> str | None:
    """Eight hex characters naming which errors a build has and on what, so two builds
    with the same value failed the same way. None for a build without errors."""
    blocking = _blocking(errors)
    if not blocking:
        return None
    named = sorted(f"{error.kind}:{error.query_name or error.card_id or ''}" for error in blocking)
    return hashlib.sha256("|".join(named).encode("utf-8")).hexdigest()[:8]


# ── Build result envelope ─────────────────────────────────────────────
#
# Every `.app` write runs the full build pipeline (parse → compile →
# execute → chart-gen → chart-exec → render). BuildResult is the
# envelope returned to the agent (via format_build_result_for_agent)
# AND persisted to `{namespace}.artifacts/build.json` for later
# inspection, telemetry, and UI rendering of failed cards.


class BuildResult(BaseModel):
    """Structured outcome of a full `.app` build.

    Returned from the write_file/edit_file hook's lint phase, persisted
    to `{namespace}.artifacts/build.json` on disk, and formatted for
    the agent as a human-readable error list tagged by `CompileError.kind`.
    """

    status: Literal["ok", "build_errors"]
    build_id: str = Field(default_factory=lambda: uuid.uuid4().hex)
    started_at: float = Field(default_factory=time.time)
    elapsed_ms: int = 0
    summary: str = ""
    errors: list[CompileError] = Field(default_factory=list)
    # Partial-success attribution so the agent knows which queries/cards
    # are known-good and can focus fixes on the failures.
    queries_ok: list[str] = Field(default_factory=list)
    queries_failed: list[str] = Field(default_factory=list)
    cards_ok: list[str] = Field(default_factory=list)
    cards_failed: list[str] = Field(default_factory=list)
    # Non-fatal advisories a VIEWER should see (e.g. bound to an ephemeral/empty
    # source) — the app page renders these in a banner, so keep them rare.
    warnings: list[str] = Field(default_factory=list)
    # Authoring guidance for the AGENT only (filter coverage, asset localization
    # notes). Rendered into the build feedback text, never to app viewers.
    authoring_notes: list[str] = Field(default_factory=list)
    # Bounded per-query content digest (row/col counts + a sample row) so the
    # agent can judge the dashboard's data without a visual self-check.
    data_digest: list[str] = Field(default_factory=list)


def _format_location(err: CompileError) -> str:
    if not err.location:
        return ""
    s, e = err.location
    if e > s:
        return f" (lines {s}-{e})"
    return f" (line {s})"


_ADVISORY_GIST_CHARS = 90


def _advisory_gist(note: str) -> str:
    first = note.split(". ", 1)[0]
    return first if len(first) <= _ADVISORY_GIST_CHARS else first[: _ADVISORY_GIST_CHARS - 1].rstrip() + "…"


def _format_advisories(result: BuildResult, shown_before: Callable[[str], bool] | None = None) -> str:
    """Render non-fatal advisories (data-shape warnings + agent-only authoring
    notes) for the agent, or '' when there are none. Composes onto both
    branches: an app can build clean yet return no rows.

    `shown_before` says whether the agent already holds a note in full. Those shrink to their
    first words on one line: repeated on every rebuild, the same advice read as an instruction,
    and once got a card nobody asked about deleted. A note that changed is a new note."""
    notes = result.warnings + result.authoring_notes
    if not notes:
        return ""
    repeated = [note for note in notes if shown_before and shown_before(note)]
    lines = ["", "📊 Heads-up:"]
    lines.extend(f"- {w}" for w in notes if w not in repeated)
    if repeated:
        lines.append("- Unchanged from an earlier build: " + "; ".join(_advisory_gist(note) for note in repeated))
    return "\n" + "\n".join(lines)


def _format_data_digest(result: BuildResult) -> str:
    """Render the bounded per-query content digest for the agent, or '' when
    empty. Lets the agent sanity-check the data (row counts, sample values)
    without a visual self-check; composes onto both branches."""
    if not result.data_digest:
        return ""
    lines = ["", "📋 Card data (row counts exact, sample values truncated):"]
    lines.extend(f"- {d}" for d in result.data_digest)
    return "\n" + "\n".join(lines)


def format_build_result_for_agent(result: BuildResult, shown_before: Callable[[str], bool] | None = None) -> str:
    """Render a BuildResult for inclusion in the write_file tool response.

    Agent sees: a one-line summary, a numbered error list with `[kind]`
    tags for programmatic dispatch, human-readable detail/hint text, and
    and a final instruction — re-write, or stop when every error is
    terminal and no rewrite could reach it. Either branch may
    append a 📊 Heads-up section carrying non-fatal advisories (e.g. every
    query returned 0 rows — a likely bad filter default or source bind).

    The output prefixes with two newlines so it composes cleanly onto
    the "Wrote N bytes to …" line the write_file handler already emits.
    """
    advisories = _format_advisories(result, shown_before)
    digest = _format_data_digest(result)

    if result.status == "ok" and not result.errors:
        if not result.summary and not advisories and not digest:
            return ""
        head = f"\n\n✅ {result.summary}" if result.summary else "\n\n✅ Build succeeded."
        return f"{head}{advisories}{digest}"

    lines = [f"\n\n⚠️ {result.summary}" if result.summary else "\n\n⚠️ App build errors:"]
    lines.append("")
    lines.append("Errors:")
    for i, err in enumerate(result.errors[:20], 1):
        lines.append(f"{i}. {err.format_for_agent()}{_format_location(err)}")

    remaining = len(result.errors) - 20
    if remaining > 0:
        lines.append(f"... and {remaining} more")

    lines.append("")
    if result.errors and all(err.kind in _TERMINAL_KINDS for err in result.errors):
        # Nothing here a rewrite can reach, so asking for one just burns turns.
        lines.append("These errors cannot be fixed by re-writing the app. Report them to the user and stop.")
    else:
        lines.append("Fix the errors and re-write.")
    return "\n".join(lines) + advisories + digest


# ── Database error classifier ─────────────────────────────────────────
#
# Postgres, BigQuery, Snowflake, and DuckDB all raise different exception
# types with different message shapes, but the failure modes we care about
# (column missing, table missing, syntax, ambiguous join) show up with
# stable-enough substrings that we can classify without per-driver
# adapters. Matches are ordered most-specific-first; falls back to
# `execution_failure` when nothing specific hits.

import re  # noqa: E402 — module-level order kept for readability

_COLUMN_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    # Postgres: `column "foo" does not exist` or `column foo does not exist`
    (re.compile(r'column\s+"?([^"\s]+)"?\s+does\s*not\s*exist', re.I), "column"),
    # BigQuery: `Unrecognized name: foo` or `Name foo not found`
    (re.compile(r"unrecognized\s+name:\s+([^\s;]+)", re.I), "column"),
    (re.compile(r"name\s+([^\s;]+)\s+not\s+found", re.I), "column"),
    # Snowflake: `invalid identifier 'FOO'`
    (re.compile(r"invalid\s+identifier\s+'([^']+)'", re.I), "column"),
    # DuckDB: `Referenced column "foo" not found`
    (re.compile(r'referenced\s+column\s+"([^"]+)"\s+not\s+found', re.I), "column"),
)

_TABLE_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    # Postgres: `relation "foo" does not exist`
    (re.compile(r'relation\s+"?([^"\s]+)"?\s+does\s*not\s*exist', re.I), "table"),
    # BigQuery: `Not found: Table foo`
    (re.compile(r"not\s+found:\s+table\s+([^\s;]+)", re.I), "table"),
    # Snowflake: `Object 'FOO' does not exist or not authorized`
    (re.compile(r"object\s+'([^']+)'\s+does\s*not\s*exist", re.I), "table"),
)

_AMBIGUOUS_PATTERNS: tuple[re.Pattern[str], ...] = (
    # Postgres: `column reference "id" is ambiguous`
    re.compile(r'column\s+reference\s+"?[^"\s]+"?\s+is\s+ambiguous', re.I),
    # BigQuery: `Column name foo is ambiguous`
    re.compile(r"column\s+name\s+\S+\s+is\s+ambiguous", re.I),
    # Generic
    re.compile(r"ambiguous\s+column", re.I),
)

_SYNTAX_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"syntax\s+error", re.I),
    re.compile(r"unexpected\s+token", re.I),
    re.compile(r"parse\s+error", re.I),
)


def classify_db_error(
    msg: str,
    query_name: str | None = None,
) -> CompileError:
    """Map a raw DB driver error message to a structured `CompileError`.

    Called from two places:
      - `_execute_sql_query` when a query fails at runtime (today → future).
      - Post-compile dry-run (Phase 3) when `EXPLAIN` rejects the SQL.

    The classifier is deliberately conservative — anything it can't
    confidently bucket stays `execution_failure` with the raw message
    preserved in `detail`. Better an unhelpful fallback than a wrong
    `kind` that triggers the wrong controller branch.
    """
    if not msg:
        return CompileError(
            kind="execution_failure",
            query_name=query_name,
            detail="Query failed with no error message.",
        )

    # Column-not-found
    for pat, _label in _COLUMN_PATTERNS:
        m = pat.search(msg)
        if m:
            col = m.group(1)
            return CompileError(
                kind="unknown_column",
                query_name=query_name,
                detail=f"Column '{col}' does not exist.",
                hint="Check the table schema. This column name may be misspelled or unavailable on this table.",
                context={"column": col, "raw": msg[:500]},
            )

    # Table-not-found
    for pat, _label in _TABLE_PATTERNS:
        m = pat.search(msg)
        if m:
            tbl = m.group(1)
            return CompileError(
                kind="unknown_table",
                query_name=query_name,
                detail=f"Table '{tbl}' does not exist.",
                hint="Verify the table is in your org catalog and the query uses the correct schema prefix.",
                context={"table": tbl, "raw": msg[:500]},
            )

    # Ambiguous join
    for pat in _AMBIGUOUS_PATTERNS:
        if pat.search(msg):
            return CompileError(
                kind="ambiguous_join",
                query_name=query_name,
                detail="Column reference is ambiguous. Qualify it with a table alias.",
                hint="Prefix the ambiguous column with its table, e.g. `orders.id` instead of `id`.",
                context={"raw": msg[:500]},
            )

    # Syntax (keep last — syntax errors are vague, other matches are more specific)
    for pat in _SYNTAX_PATTERNS:
        if pat.search(msg):
            return CompileError(
                kind="syntax_error",
                query_name=query_name,
                detail=msg.strip().split("\n")[0][:200],
                hint="The generated SQL could not be parsed. Re-emit with simpler structure.",
                context={"raw": msg[:500]},
            )

    return CompileError(
        kind="execution_failure",
        query_name=query_name,
        detail=msg.strip().split("\n")[0][:200],
        context={"raw": msg[:500]},
    )


__all__ = [
    "BuildResult",
    "CompileError",
    "CompileErrorKind",
    "blame_counts",
    "classify_db_error",
    "error_kind_counts",
    "error_signature",
    "format_build_result_for_agent",
    "is_retriable",
]
