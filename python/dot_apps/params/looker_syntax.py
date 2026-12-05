"""Lossless lexical helpers for Dot's ``explore(...)`` query language.

The surrounding text is warehouse SQL, while the call body is a small JSON5-like
argument language. SQL parsers cannot parse the mixed document and a regex cannot
safely balance it. This module owns the linear lexical pass, exact source spans,
and the shared supported-argument grammar.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass

import json5

_IDENTIFIER_CHARACTERS = frozenset("_$")
# A dollar-quote tag follows unquoted-identifier rules, which admit non-ASCII letters.
_DOLLAR_QUOTE_RE = re.compile(r"\$(?:[^\W\d]\w*)?\$")
_MATCHING_DELIMITER = {"(": ")", "[": "]", "{": "}"}
_SUPPORTED_ARGUMENTS = frozenset({"name", "fields", "filters", "sorts", "limit", "pivots"})
_LOOKER_FIELD_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$")


def is_looker_field_reference(value: str) -> bool:
    """Return whether ``value`` is one exact Looker ``view.field`` name."""
    return _LOOKER_FIELD_RE.fullmatch(value) is not None


def ensure_authorized_explore_names(source: str, model_name: str, explore_name: str) -> str:
    """Make legacy Explore calls self-contained within one authorized source.

    Missing names receive ``model.explore``. A bare historical name is
    qualified only when it exactly matches the authorized Explore; every
    other explicit name is preserved for the normal fail-closed validator.
    """
    if not model_name or not explore_name:
        return source

    qualified = f"{model_name}.{explore_name}"
    edits: list[tuple[int, int, str]] = []
    for call in find_explore_calls(source):
        arguments = parse_explore_arguments(source, call)
        name_argument = arguments.get("name")
        if name_argument is not None:
            try:
                current = json5.loads(name_argument.value(source), allow_duplicate_keys=False)
            except Exception:
                continue
            if current == explore_name:
                edits.append((name_argument.value_start, name_argument.value_end, json.dumps(qualified)))
            continue

        content = call.content(source)
        leading_match = re.match(r"\s*", content)
        leading = leading_match.group(0) if leading_match is not None else ""
        body = content[len(leading) :]
        inserted = f"{leading}name={json.dumps(qualified)}"
        if body:
            inserted += f",\n{leading}{body}"
        edits.append((call.content_start, call.content_end, inserted))

    for start, end, replacement in reversed(edits):
        source = source[:start] + replacement + source[end:]
    return source


@dataclass(frozen=True)
class ExploreCall:
    """Exact half-open source spans for one real ``explore(...)`` call."""

    start: int
    end: int
    content_start: int
    content_end: int

    def text(self, source: str) -> str:
        return source[self.start : self.end]

    def content(self, source: str) -> str:
        return source[self.content_start : self.content_end]


@dataclass(frozen=True)
class ExploreArgument:
    """One top-level Explore argument and its exact value span."""

    name: str
    value_start: int
    value_end: int

    def value(self, source: str) -> str:
        return source[self.value_start : self.value_end]


def _is_identifier_character(char: str) -> bool:
    return char.isalnum() or char in _IDENTIFIER_CHARACTERS


def _skip_quoted(source: str, start: int, *, bracket_identifier: bool = False) -> int | None:
    """Return the first position after a quoted token, or ``None`` if not quoted.

    SQL quote doubling and backslash escapes are both recognized.  Square-bracket
    identifiers are enabled only while scanning outer SQL because ``[...]`` is an
    array in the Explore argument language.
    """
    quote = source[start]
    if quote not in {"'", '"', "`"}:
        if not (bracket_identifier and quote == "["):
            return None
        end = start + 1
        while end < len(source):
            if source[end] == "]":
                if end + 1 < len(source) and source[end + 1] == "]":
                    end += 2
                    continue
                return end + 1
            end += 1
        return len(source)

    triple = quote * 3
    quote_run = 1
    while start + quote_run < len(source) and source[start + quote_run] == quote:
        quote_run += 1
    if quote_run != 4 and source.startswith(triple, start):
        end = start + 3
        while end < len(source):
            if source[end] == "\\":
                end = min(end + 2, len(source))
                continue
            if source.startswith(triple, end):
                return end + 3
            end += 1
        return len(source)

    end = start + 1
    while end < len(source):
        char = source[end]
        if char == "\\":
            end = min(end + 2, len(source))
            continue
        if char == quote:
            if end + 1 < len(source) and source[end + 1] == quote:
                end += 2
                continue
            return end + 1
        end += 1
    return len(source)


def _skip_dollar_quoted(source: str, start: int) -> int | None:
    match = _DOLLAR_QUOTE_RE.match(source, start)
    if match is None:
        return None
    tag = match.group(0)
    end = source.find(tag, match.end())
    return len(source) if end < 0 else end + len(tag)


def _skip_comment(source: str, start: int, *, json5_mode: bool = False) -> int | None:
    # MySQL/BigQuery accept ``#`` comments, while PostgreSQL uses ``#>``,
    # ``#>>`` and ``#-`` as JSON operators.  Keep those operators executable.
    hash_comment = source[start] == "#" and not source.startswith(("#>", "#-"), start)
    if source.startswith("--", start) or hash_comment or (json5_mode and source.startswith("//", start)):
        line_feed = source.find("\n", start + 1)
        carriage_return = source.find("\r", start + 1)
        endings = [position for position in (line_feed, carriage_return) if position >= 0]
        return len(source) if not endings else min(endings) + 1
    if not source.startswith("/*", start):
        return None

    depth = 1
    cursor = start + 2
    while cursor < len(source):
        if source.startswith("/*", cursor):
            depth += 1
            cursor += 2
        elif source.startswith("*/", cursor):
            depth -= 1
            cursor += 2
            if depth == 0:
                return cursor
        else:
            cursor += 1
    return len(source)


def _skip_non_code(
    source: str,
    start: int,
    *,
    bracket_identifier: bool = False,
    json5_mode: bool = False,
) -> int | None:
    comment_end = _skip_comment(source, start, json5_mode=json5_mode)
    if comment_end is not None:
        return comment_end
    dollar_end = _skip_dollar_quoted(source, start) if source[start] == "$" else None
    if dollar_end is not None:
        return dollar_end
    return _skip_quoted(source, start, bracket_identifier=bracket_identifier)


def _find_call_end(source: str, opening_parenthesis: int) -> int:
    depth = 1
    cursor = opening_parenthesis + 1
    while cursor < len(source):
        skipped = _skip_non_code(source, cursor, json5_mode=True)
        if skipped is not None:
            cursor = skipped
            continue
        char = source[cursor]
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return cursor
        cursor += 1
    raise SyntaxError(f"Unclosed explore() call at position {opening_parenthesis}.")


def find_explore_calls(source: str) -> list[ExploreCall]:
    """Find real Explore calls outside SQL strings, identifiers, and comments.

    Runtime is linear in ``len(source)``.  Returned spans preserve the original
    text byte-for-byte and can therefore be used for safe placeholder substitution.
    """
    calls: list[ExploreCall] = []
    cursor = 0
    source_length = len(source)
    while cursor < source_length:
        skipped = _skip_non_code(source, cursor, bracket_identifier=True)
        if skipped is not None:
            cursor = skipped
            continue

        word_end = cursor + len("explore")
        if source[cursor:word_end].casefold() != "explore":
            cursor += 1
            continue
        if cursor > 0 and (_is_identifier_character(source[cursor - 1]) or source[cursor - 1] == "."):
            cursor += 1
            continue
        if word_end < source_length and _is_identifier_character(source[word_end]):
            cursor += 1
            continue

        opening = word_end
        while opening < source_length:
            if source[opening].isspace():
                opening += 1
                continue
            comment_end = _skip_comment(source, opening)
            if comment_end is None:
                break
            opening = comment_end
        if opening >= source_length or source[opening] != "(":
            cursor = word_end
            continue

        closing = _find_call_end(source, opening)
        calls.append(ExploreCall(cursor, closing + 1, opening + 1, closing))
        cursor = closing + 1
    return calls


def _top_level_segments(source: str, start: int, end: int) -> list[tuple[int, int]]:
    segments: list[tuple[int, int]] = []
    stack: list[tuple[str, int]] = []
    segment_start = start
    cursor = start
    while cursor < end:
        skipped = _skip_non_code(source, cursor, json5_mode=True)
        if skipped is not None:
            cursor = min(skipped, end)
            continue
        char = source[cursor]
        if char in _MATCHING_DELIMITER:
            stack.append((char, cursor))
        elif char in _MATCHING_DELIMITER.values():
            if not stack or _MATCHING_DELIMITER[stack[-1][0]] != char:
                if stack:
                    opening, position = stack[-1]
                    raise SyntaxError(f"Mismatched brackets: {opening!r} at position {position} closed with {char!r}.")
                raise SyntaxError(f"Mismatched brackets: unexpected {char!r} in explore() at position {cursor}.")
            stack.pop()
        elif char == "," and not stack:
            segments.append((segment_start, cursor))
            segment_start = cursor + 1
        cursor += 1
    if stack:
        delimiter, position = stack[-1]
        raise SyntaxError(f"Mismatched brackets: unclosed {delimiter!r} in explore() at position {position}.")
    segments.append((segment_start, end))
    return segments


def _top_level_equal(source: str, start: int, end: int) -> int | None:
    stack: list[str] = []
    cursor = start
    while cursor < end:
        skipped = _skip_non_code(source, cursor, json5_mode=True)
        if skipped is not None:
            cursor = min(skipped, end)
            continue
        char = source[cursor]
        if char in _MATCHING_DELIMITER:
            stack.append(char)
        elif char in _MATCHING_DELIMITER.values():
            if stack:
                stack.pop()
        elif char == "=" and not stack:
            return cursor
        cursor += 1
    return None


def parse_explore_arguments(source: str, call: ExploreCall) -> dict[str, ExploreArgument]:
    """Parse top-level ``name=value`` spans without interpreting their values."""
    arguments: dict[str, ExploreArgument] = {}
    segments = _top_level_segments(source, call.content_start, call.content_end)
    for segment_index, (start, end) in enumerate(segments):
        trivia_cursor = start
        while trivia_cursor < end:
            if source[trivia_cursor].isspace():
                trivia_cursor += 1
                continue
            skipped = _skip_comment(source, trivia_cursor, json5_mode=True)
            if skipped is None:
                break
            trivia_cursor = min(skipped, end)
        if trivia_cursor == end:
            if segment_index == len(segments) - 1:
                continue
            raise SyntaxError(f"Explore argument at position {start} is empty.")
        equal = _top_level_equal(source, start, end)
        if equal is None:
            raise SyntaxError(f"Explore argument at position {start} must use name=value syntax.")
        name_start = start
        while name_start < equal:
            if source[name_start].isspace():
                name_start += 1
                continue
            skipped = _skip_comment(source, name_start, json5_mode=True)
            if skipped is None:
                break
            name_start = min(skipped, equal)
        name_match = re.match(r"[A-Za-z_][A-Za-z0-9_]*", source[name_start:equal])
        if name_match is None:
            raise SyntaxError(f"Invalid Explore argument name at position {start}.")
        original_name = name_match.group(0)
        name_tail = name_start + len(original_name)
        while name_tail < equal:
            if source[name_tail].isspace():
                name_tail += 1
                continue
            skipped = _skip_comment(source, name_tail, json5_mode=True)
            if skipped is None:
                raise SyntaxError(f"Invalid Explore argument name at position {start}.")
            name_tail = min(skipped, equal)
        name = original_name.casefold()
        value_start = equal + 1
        while value_start < end:
            if source[value_start].isspace():
                value_start += 1
                continue
            skipped = _skip_comment(source, value_start, json5_mode=True)
            if skipped is None:
                break
            value_start = min(skipped, end)
        value_end = end
        while value_end > value_start and source[value_end - 1].isspace():
            value_end -= 1
        if value_start == value_end:
            raise SyntaxError(f"Explore argument {name!r} has no value.")
        if name in arguments:
            raise SyntaxError(f"Explore argument {name!r} is duplicated.")
        arguments[name] = ExploreArgument(name, value_start, value_end)
    return arguments


def validate_explore_arguments(
    source: str,
    arguments: dict[str, ExploreArgument],
    *,
    require_fields: bool = False,
) -> dict[str, object]:
    """Decode and validate the supported Explore argument grammar."""
    unknown = set(arguments).difference(_SUPPORTED_ARGUMENTS)
    if unknown:
        raise SyntaxError("Unsupported Looker explore argument(s): " + ", ".join(sorted(unknown)))

    decoded: dict[str, object] = {}
    for name, argument in arguments.items():
        try:
            value = json5.loads(argument.value(source), allow_duplicate_keys=False)
        except Exception as error:
            raise SyntaxError(f"Looker explore argument {name!r} is not valid JSON5.") from error
        if name == "name":
            if not isinstance(value, str):
                raise SyntaxError("The Looker explore name must be a quoted model.explore string.")
            model, separator, explore = value.partition(".")
            if not separator or not model or not explore:
                raise ValueError(f"Looker explore must be 'model.explore', got {value!r}")
        elif name in {"fields", "sorts", "pivots"}:
            if not isinstance(value, list) or any(not isinstance(item, str) or not item.strip() for item in value):
                raise SyntaxError(f"Looker explore {name} must be an array of non-empty strings.")
        elif name == "filters":
            if not isinstance(value, dict) or any(
                not isinstance(key, str) or not isinstance(item, str) for key, item in value.items()
            ):
                raise SyntaxError("Looker explore filters must be an object with string keys and values.")
        elif name == "limit" and (isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 100_000):
            raise SyntaxError("Looker explore limit must be an integer from 1 through 100000.")
        decoded[name] = value

    if require_fields and not decoded.get("fields"):
        raise SyntaxError("Looker semantic App queries must request at least one field.")
    return decoded


def delimited_value_body(
    source: str,
    argument: ExploreArgument,
    opening: str,
    closing: str,
) -> tuple[int, int] | None:
    """Return the body span of an argument whose value is one delimited container."""
    cursor = argument.value_start
    while cursor < argument.value_end:
        if source[cursor].isspace():
            cursor += 1
            continue
        skipped = _skip_comment(source, cursor, json5_mode=True)
        if skipped is None:
            break
        cursor = min(skipped, argument.value_end)
    if cursor >= argument.value_end or source[cursor] != opening:
        return None

    depth = 1
    body_start = cursor + 1
    cursor += 1
    while cursor < argument.value_end:
        skipped = _skip_non_code(source, cursor, json5_mode=True)
        if skipped is not None:
            cursor = min(skipped, argument.value_end)
            continue
        if source[cursor] == opening:
            depth += 1
        elif source[cursor] == closing:
            depth -= 1
            if depth == 0:
                body_end = cursor
                cursor += 1
                while cursor < argument.value_end:
                    if source[cursor].isspace():
                        cursor += 1
                        continue
                    skipped = _skip_comment(source, cursor, json5_mode=True)
                    if skipped is None:
                        return None
                    cursor = min(skipped, argument.value_end)
                return body_start, body_end
        cursor += 1
    raise SyntaxError(f"Unclosed {opening!r} value for Explore argument {argument.name!r}.")


def replace_explore_calls(source: str, calls: list[ExploreCall], replacements: list[str]) -> str:
    """Replace exact call spans in one pass while preserving all surrounding SQL."""
    if len(calls) != len(replacements):
        raise ValueError("Every Explore call must have exactly one replacement.")
    parts: list[str] = []
    cursor = 0
    for call, replacement in zip(calls, replacements, strict=True):
        parts.extend((source[cursor : call.start], replacement))
        cursor = call.end
    parts.append(source[cursor:])
    return "".join(parts)


def check_parenthesis_balance(source: str, *, semantic_explore: bool = False) -> tuple[bool, str]:
    """Check outer-SQL parentheses using the same lossless lexical rules.

    Validated Explore calls are skipped as balanced units because their body uses
    JSON5 comment rules rather than warehouse-SQL comment rules.
    """
    calls_by_start = {call.start: call for call in (find_explore_calls(source) if semantic_explore else [])}
    depth = 0
    line = 1
    cursor = 0
    while cursor < len(source):
        call = calls_by_start.get(cursor)
        if call is not None:
            line += source[cursor : call.end].count("\n")
            cursor = call.end
            continue
        skipped = _skip_non_code(source, cursor, bracket_identifier=True)
        if skipped is not None:
            line += source[cursor:skipped].count("\n")
            cursor = skipped
            continue
        char = source[cursor]
        if char == "\n":
            line += 1
        elif char == "(":
            depth += 1
        elif char == ")":
            if depth == 0:
                return False, f"unmatched ')' at line {line}"
            depth -= 1
        cursor += 1
    if depth:
        return False, f"{depth} unclosed '(' (check WHERE / SELECT parens)"
    return True, ""


def executable_sql_regions(source: str, *, include_explore_calls: bool = False) -> list[tuple[int, int]]:
    """Return half-open outer-SQL code regions, excluding strings/comments.

    Parameter compilation opts into whole Explore-call regions because markers in
    its quoted JSON5 values are executable in the native parameter channel.
    """
    calls = find_explore_calls(source) if include_explore_calls else []
    calls_by_start = {call.start: call for call in calls}
    regions: list[tuple[int, int]] = []
    region_start: int | None = None
    cursor = 0

    def close_region(end: int) -> None:
        nonlocal region_start
        if region_start is not None and region_start < end:
            regions.append((region_start, end))
        region_start = None

    while cursor < len(source):
        call = calls_by_start.get(cursor)
        if call is not None:
            if region_start is None:
                region_start = cursor
            cursor = call.end
            continue
        skipped = _skip_non_code(source, cursor, bracket_identifier=True)
        if skipped is not None:
            close_region(cursor)
            cursor = skipped
            continue
        if region_start is None:
            region_start = cursor
        cursor += 1
    close_region(len(source))
    return regions


def explore_json5_comment_regions(source: str) -> list[tuple[int, int]]:
    """Return JSON5 comment spans inside real Explore calls.

    Markers in quoted Explore strings are executable for Dot's native
    parameter channel, but marker-looking text in surrounding JSON5 comments
    is not. Keeping these spans in the shared lexer prevents each consumer
    from approximating JSON5 strings/comments differently.
    """
    regions: list[tuple[int, int]] = []
    for call in find_explore_calls(source):
        cursor = call.content_start
        while cursor < call.content_end:
            comment_end = _skip_comment(source, cursor, json5_mode=True)
            if comment_end is not None:
                regions.append((cursor, min(comment_end, call.content_end)))
                cursor = comment_end
                continue
            quoted_end = _skip_quoted(source, cursor)
            cursor = quoted_end if quoted_end is not None else cursor + 1
    return regions
