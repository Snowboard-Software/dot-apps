"""Direct SQL execution across DuckDB, Postgres, BigQuery, Snowflake, and ClickHouse."""

from __future__ import annotations

import atexit
import contextlib
import importlib
import itertools
import numbers
import re
import threading
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import duckdb

from dot_apps.connectors.config import ConnectionConfig, ConnectionsRegistry
from dot_apps.parser.app_models import ColumnDef
from dot_apps.parser.json_utils import to_jsonable

DEFAULT_MAX_ROWS = 20_000
_EXPLAIN_LINE_RE = re.compile(r"(LINE\s+\d+:\s*)(?:EXPLAIN|DESCRIBE)\s+", re.IGNORECASE)


def _import_optional(module_name: str) -> Any:
    """Dynamically import an optional SQL driver without static import-not-found suppression."""
    return importlib.import_module(module_name)


class QueryExecutionError(RuntimeError):
    """Raised when a SQL query produces an invalid or unsafe result contract (e.g. duplicate columns)."""


class _DuckDBPool:
    """Thread-safe pool of read-only root DuckDB connections (call `.cursor()` per query).

    Read-write file connections are NOT pooled so they never hold exclusive OS file locks
    against `malloy-engine` or collide with read-only handles on the same `.duckdb` file.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._ro_conns: dict[str, duckdb.DuckDBPyConnection] = {}
        atexit.register(self.close_all)

    def cursor(self, db_path: str, read_only: bool) -> duckdb.DuckDBPyConnection:
        if db_path == ":memory:":
            return duckdb.connect(database=":memory:")
        if not read_only:
            # Release any cached RO handle for this file so DuckDB config never clashes
            stale = None
            with self._lock:
                stale = self._ro_conns.pop(db_path, None)
            if stale is not None:
                with contextlib.suppress(Exception):
                    stale.close()
            return duckdb.connect(database=db_path, read_only=False)
        with self._lock:
            root = self._ro_conns.get(db_path)
            if root is None:
                root = duckdb.connect(database=db_path, read_only=True)
                self._ro_conns[db_path] = root
            return root.cursor()

    def close_all(self) -> None:
        with self._lock:
            conns = list(self._ro_conns.values())
            self._ro_conns.clear()
        for con in conns:
            with contextlib.suppress(Exception):
                con.close()


_DUCKDB_POOL = _DuckDBPool()


def close_sql_pools() -> None:
    _DUCKDB_POOL.close_all()


def infer_column_type(value: Any) -> str:
    if value is None:
        return "text"
    # Check bool (including numpy.bool_) before numbers.Real because bool subclasses int
    if isinstance(value, bool) or type(value).__name__ == "bool_":
        return "boolean"
    if isinstance(value, (int, float, Decimal, numbers.Real)):
        return "number"
    if isinstance(value, (datetime, date)):
        return "date"
    return "text"


_NUMERIC_SQL_TYPES = frozenset(
    {
        "INT",
        "INT2",
        "INT4",
        "INT8",
        "INT16",
        "INT32",
        "INT64",
        "INT128",
        "INT256",
        "INTEGER",
        "TINYINT",
        "SMALLINT",
        "MEDIUMINT",
        "BIGINT",
        "HUGEINT",
        "UTINYINT",
        "USMALLINT",
        "UINTEGER",
        "UBIGINT",
        "UHUGEINT",
        "UINT8",
        "UINT16",
        "UINT32",
        "UINT64",
        "UINT128",
        "UINT256",
        "SIGNED",
        "UNSIGNED",
        "FLOAT",
        "FLOAT4",
        "FLOAT8",
        "FLOAT32",
        "FLOAT64",
        "DOUBLE",
        "REAL",
        "DECIMAL",
        "DECIMAL32",
        "DECIMAL64",
        "DECIMAL128",
        "DECIMAL256",
        "NUMERIC",
        "BIGNUMERIC",
        "DEC",
        "FIXED",
        "NUMBER",
        "MONEY",
        "SMALLSERIAL",
        "SERIAL",
        "BIGSERIAL",
    }
)

_BOOLEAN_SQL_TYPES = frozenset({"BOOL", "BOOLEAN"})

_DATE_SQL_TYPES = frozenset(
    {
        "DATE",
        "DATE32",
        "TIME",
        "TIMETZ",
        "TIME_NS",
        "TIMESTAMP",
        "TIMESTAMPTZ",
        "TIMESTAMP_S",
        "TIMESTAMP_MS",
        "TIMESTAMP_NS",
        "TIMESTAMP_LTZ",
        "TIMESTAMP_NTZ",
        "TIMESTAMP_TZ",
        "DATETIME",
        "DATETIME64",
        "SMALLDATETIME",
    }
)

_TEXT_SQL_TYPES = frozenset(
    {
        "CHAR",
        "CHARACTER",
        "NCHAR",
        "VARCHAR",
        "NVARCHAR",
        "TEXT",
        "STRING",
        "CLOB",
        "UUID",
        "ENUM",
        "INTERVAL",
        "STRUCT",
        "MAP",
        "LIST",
        "ARRAY",
        "JSON",
        "JSONB",
        "VARIANT",
        "OBJECT",
        "UNION",
        "BLOB",
        "BYTEA",
        "BINARY",
        "VARBINARY",
        "BIT",
    }
)

_PG_OID_TO_COL_TYPE: dict[int, str] = {
    16: "boolean",
    20: "number",  # int8
    21: "number",  # int2
    23: "number",  # int4
    700: "number",  # float4
    701: "number",  # float8
    1700: "number",  # numeric
    1082: "date",  # date
    1083: "date",  # time
    1114: "date",  # timestamp
    1184: "date",  # timestamptz
    1266: "date",  # timetz
    25: "text",  # text
    1042: "text",  # bpchar
    1043: "text",  # varchar
    1186: "text",  # interval
    2950: "text",  # uuid
    114: "text",  # json
    3802: "text",  # jsonb
}

_SNOWFLAKE_TYPE_CODE_TO_COL_TYPE: dict[int, str] = {
    0: "number",  # FIXED
    1: "number",  # REAL
    5: "number",  # VARIANT/FLOAT numeric
    3: "date",  # DATE
    4: "date",  # TIMESTAMP
    6: "date",  # TIMESTAMP_LTZ
    7: "date",  # TIMESTAMP_TZ
    8: "date",  # TIMESTAMP_NTZ
    12: "date",  # TIME
    13: "boolean",  # BOOLEAN
    2: "text",  # TEXT
    9: "text",  # OBJECT
    10: "text",  # ARRAY
    11: "text",  # BINARY
}


def _unwrap_sql_type_wrappers(raw_upper: str) -> str:
    """Unwrap ClickHouse-style scalar wrappers like Nullable(Int64) or LowCardinality(String)."""
    t = raw_upper.strip()
    while True:
        m = re.match(r"^(?:NULLABLE|LOWCARDINALITY)\((.+)\)$", t)
        if not m:
            return t
        t = m.group(1).strip()


def _sql_type_name_to_col_type(raw_type: Any) -> str | None:
    """Map a top-level SQL type name to canonical column type, or None if unknown.

    Only inspects the top-level SQL type token (before `(`, `[`, `<`, or whitespace), so
    composite/collection types like `INT[]`, `STRUCT(n INT)`, and `INTERVAL` map to `text`
    rather than `number`.
    """
    if raw_type is None:
        return None
    t = _unwrap_sql_type_wrappers(str(raw_type).upper())
    if not t:
        return None
    # Array/list suffixes such as INT[], INTEGER[3], VARCHAR[][] are collections, never scalars
    if "[" in t:
        return "text"
    top = re.split(r"[\s(\[<]", t, maxsplit=1)[0]
    if top in _BOOLEAN_SQL_TYPES:
        return "boolean"
    if top in _NUMERIC_SQL_TYPES:
        return "number"
    if top in _DATE_SQL_TYPES:
        return "date"
    if top in _TEXT_SQL_TYPES:
        return "text"
    return None


def _pg_type_code_to_col_type(type_code: Any) -> str | None:
    if isinstance(type_code, int) and not isinstance(type_code, bool):
        return _PG_OID_TO_COL_TYPE.get(type_code)
    return _sql_type_name_to_col_type(type_code)


def _snowflake_type_code_to_col_type(type_code: Any) -> str | None:
    if isinstance(type_code, int) and not isinstance(type_code, bool):
        return _SNOWFLAKE_TYPE_CODE_TO_COL_TYPE.get(type_code)
    return _sql_type_name_to_col_type(type_code)


def _duckdb_type_to_col_type(raw_type: str) -> str:
    return _sql_type_name_to_col_type(raw_type) or "text"


def _check_duplicate_columns(col_names: list[str]) -> None:
    seen: set[str] = set()
    dups: list[str] = []
    for name in col_names:
        if name in seen and name not in dups:
            dups.append(name)
        seen.add(name)
    if dups:
        dup_list = ", ".join(repr(d) for d in dups)
        raise QueryExecutionError(
            f"Duplicate column name(s) {dup_list} in query result — alias columns uniquely with AS."
        )


def rows_from_cursor_result(
    col_names: list[str],
    raw_rows: list[tuple[Any, ...]],
    row_limit: int = DEFAULT_MAX_ROWS,
    *,
    col_types: list[str | None] | None = None,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    _check_duplicate_columns(col_names)
    truncated = len(raw_rows) > row_limit
    sliced = raw_rows[:row_limit]
    dict_rows: list[dict[str, Any]] = []
    sample_values: dict[str, Any] = {}
    for row in sliced:
        rec: dict[str, Any] = {}
        for idx, name in enumerate(col_names):
            val = to_jsonable(row[idx], default=str)
            rec[name] = val
            if name not in sample_values and val is not None:
                sample_values[name] = row[idx]
        dict_rows.append(rec)
    columns: list[ColumnDef] = []
    for idx, name in enumerate(col_names):
        declared_type = col_types[idx] if (col_types is not None and idx < len(col_types)) else None
        resolved_type = declared_type or infer_column_type(sample_values.get(name))
        columns.append(ColumnDef(name=name, type=resolved_type))
    return columns, dict_rows, len(dict_rows), truncated


def dialect_for_connection(conn: ConnectionConfig) -> str:
    mapping = {
        "duckdb": "duckdb",
        "postgres": "postgres",
        "postgresql": "postgres",
        "bigquery": "bigquery",
        "snowflake": "snowflake",
        "clickhouse": "clickhouse",
        "mysql": "mysql",
        "databricks": "databricks",
        "redshift": "redshift",
    }
    return mapping.get(conn.type.lower(), "postgres")


def _clean_explain_error(exc: Exception) -> RuntimeError:
    msg = _EXPLAIN_LINE_RE.sub(r"\1", str(exc))
    return RuntimeError(msg)


def execute_sql(
    conn: ConnectionConfig,
    sql: str,
    registry: ConnectionsRegistry,
    *,
    row_limit: int = DEFAULT_MAX_ROWS,
    explain_only: bool = False,
    read_only: bool = False,
    working_dir: Path | None = None,
    workspace_root: Path | None = None,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    kind = conn.type.lower()
    if kind == "duckdb":
        return _execute_duckdb(
            conn,
            sql,
            registry,
            row_limit=row_limit,
            explain_only=explain_only,
            read_only=read_only,
            working_dir=working_dir,
            workspace_root=workspace_root,
        )
    if kind in {"postgres", "postgresql", "redshift"}:
        return _execute_postgres(conn, sql, row_limit=row_limit, explain_only=explain_only, read_only=read_only)
    if kind == "bigquery":
        if read_only and not explain_only:
            raise RuntimeError(
                f"Driver '{conn.type}' cannot enforce read-only transactions for live sampling; "
                "use schema-only inspection or a read-only database role."
            )
        return _execute_bigquery(conn, sql, row_limit=row_limit, explain_only=explain_only)
    if kind == "snowflake":
        if read_only and not explain_only:
            raise RuntimeError(
                f"Driver '{conn.type}' cannot enforce read-only transactions for live sampling; "
                "use schema-only inspection or a read-only database role."
            )
        return _execute_snowflake(conn, sql, row_limit=row_limit, explain_only=explain_only)
    if kind == "clickhouse":
        if read_only and not explain_only:
            raise RuntimeError(
                f"Driver '{conn.type}' cannot enforce read-only transactions for live sampling; "
                "use schema-only inspection or a read-only database role."
            )
        return _execute_clickhouse(conn, sql, row_limit=row_limit, explain_only=explain_only)
    raise ValueError(f"Unsupported SQL connection type: '{conn.type}'")


def _execute_duckdb(
    conn: ConnectionConfig,
    sql: str,
    registry: ConnectionsRegistry,
    *,
    row_limit: int,
    explain_only: bool,
    read_only: bool = False,
    working_dir: Path | None,
    workspace_root: Path | None = None,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    db_path = conn.path or ":memory:"
    if db_path != ":memory:":
        resolved = registry.resolve_path(db_path)
        db_path = str(resolved)
    effective_read_only = bool((conn.read_only or read_only) and db_path != ":memory:")
    cur = _DUCKDB_POOL.cursor(db_path, effective_read_only)
    try:
        search_dirs: list[str] = []
        for candidate_dir in (working_dir, workspace_root, registry.config_dir, registry.workspace_root):
            if candidate_dir is None:
                continue
            s = str(candidate_dir.resolve())
            if s not in search_dirs:
                search_dirs.append(s)
        cur.execute("SET file_search_path = ?", [",".join(search_dirs)])
        if explain_only:
            try:
                # DESCRIBE validates syntax + schema and returns exact output column names without running full scan
                desc_rows = cur.execute(f"DESCRIBE {sql}").fetchall()
                col_names = [str(r[0]) for r in desc_rows]
                _check_duplicate_columns(col_names)
                cols = [ColumnDef(name=str(r[0]), type=_duckdb_type_to_col_type(str(r[1]))) for r in desc_rows]
                return cols, [], 0, False
            except QueryExecutionError:
                raise
            except Exception as exc:
                # Fallback to EXPLAIN for statements DESCRIBE doesn't wrap (e.g. PRAGMA / DDL)
                try:
                    cur.execute(f"EXPLAIN {sql}")
                    return [], [], 0, False
                except Exception as exc2:
                    raise _clean_explain_error(exc2) from exc
        res = cur.execute(sql)
        if res.description is None:
            return [], [], 0, False
        col_names = [d[0] for d in res.description]
        col_types = [_sql_type_name_to_col_type(d[1]) for d in res.description]
        raw_rows = res.fetchmany(row_limit + 1)
        return rows_from_cursor_result(col_names, raw_rows, row_limit=row_limit, col_types=col_types)
    finally:
        cur.close()


def _execute_postgres(
    conn: ConnectionConfig,
    sql: str,
    *,
    row_limit: int,
    explain_only: bool,
    read_only: bool = False,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    try:
        psycopg = _import_optional("psycopg")
    except ImportError as exc:
        raise RuntimeError("Install postgres support: `pip install dot-apps[postgres]`") from exc

    dsn = conn.dsn or conn.url
    kwargs: dict[str, Any] = {}
    if not dsn:
        kwargs = {
            "host": conn.host or "localhost",
            "port": conn.port or 5432,
            "dbname": conn.database or "postgres",
            "user": conn.user or "postgres",
            "password": conn.password or "",
        }
    with psycopg.connect(dsn, **kwargs) if dsn else psycopg.connect(**kwargs) as pg, pg.cursor() as cur:
        if explain_only:
            try:
                cur.execute("SET standard_conforming_strings = on")
                cur.execute(f"EXPLAIN {sql}")
            except Exception as exc:
                raise _clean_explain_error(exc) from exc
            return [], [], 0, False
        if read_only:
            if hasattr(pg, "set_session"):
                pg.set_session(readonly=True)
            else:
                if hasattr(pg, "autocommit"):
                    with contextlib.suppress(Exception):
                        pg.autocommit = True
                cur.execute("BEGIN TRANSACTION READ ONLY")
        try:
            cur.execute("SET standard_conforming_strings = on")
            cur.execute(sql)
            if cur.description is None:
                return [], [], 0, False
            col_names = [d.name if hasattr(d, "name") else d[0] for d in cur.description]
            col_types = [
                _pg_type_code_to_col_type(d.type_code if hasattr(d, "type_code") else (d[1] if len(d) > 1 else None))
                for d in cur.description
            ]
            raw_rows = cur.fetchmany(row_limit + 1)
            return rows_from_cursor_result(col_names, raw_rows, row_limit=row_limit, col_types=col_types)
        finally:
            if read_only:
                try:
                    if hasattr(pg, "rollback"):
                        pg.rollback()
                    else:
                        cur.execute("ROLLBACK")
                except Exception:
                    pass


def _execute_bigquery(
    conn: ConnectionConfig,
    sql: str,
    *,
    row_limit: int,
    explain_only: bool,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    try:
        bigquery = _import_optional("google.cloud.bigquery")
    except ImportError as exc:
        raise RuntimeError("Install BigQuery support: `pip install dot-apps[bigquery]`") from exc

    if conn.credentials_path:
        client = bigquery.Client.from_service_account_json(
            conn.credentials_path,
            project=conn.project,
            location=conn.location,
        )
    else:
        client = bigquery.Client(project=conn.project, location=conn.location)
    job_config = bigquery.QueryJobConfig(dry_run=explain_only, use_query_cache=True)
    job = client.query(sql, job_config=job_config)
    if explain_only:
        cols = [
            ColumnDef(name=field.name, type=_sql_type_name_to_col_type(field.field_type) or "text")
            for field in (job.schema or [])
        ]
        _check_duplicate_columns([c.name for c in cols])
        return cols, [], 0, False
    result = job.result(max_results=row_limit + 1)
    col_names = [field.name for field in result.schema]
    col_types = [_sql_type_name_to_col_type(field.field_type) for field in result.schema]
    raw_rows = [tuple(row.values()) for row in itertools.islice(result, row_limit + 1)]
    return rows_from_cursor_result(col_names, raw_rows, row_limit=row_limit, col_types=col_types)


def _execute_snowflake(
    conn: ConnectionConfig,
    sql: str,
    *,
    row_limit: int,
    explain_only: bool,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    try:
        snowflake_connector = _import_optional("snowflake.connector")
    except ImportError as exc:
        raise RuntimeError("Install Snowflake support: `pip install dot-apps[snowflake]`") from exc

    sf = snowflake_connector.connect(
        account=conn.account,
        user=conn.user,
        password=conn.password,
        warehouse=conn.warehouse,
        database=conn.database,
        schema=conn.schema_name,
        role=conn.role,
    )
    try:
        cur = sf.cursor()
        if explain_only:
            try:
                cur.execute(f"EXPLAIN {sql}")
            except Exception as exc:
                raise _clean_explain_error(exc) from exc
            return [], [], 0, False
        cur.execute(sql)
        if cur.description is None:
            return [], [], 0, False
        col_names = [d.name if hasattr(d, "name") else d[0] for d in cur.description]
        col_types = [
            _snowflake_type_code_to_col_type(d.type_code if hasattr(d, "type_code") else (d[1] if len(d) > 1 else None))
            for d in cur.description
        ]
        raw_rows = cur.fetchmany(row_limit + 1)
        return rows_from_cursor_result(col_names, raw_rows, row_limit=row_limit, col_types=col_types)
    finally:
        sf.close()


def _execute_clickhouse(
    conn: ConnectionConfig,
    sql: str,
    *,
    row_limit: int,
    explain_only: bool,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    try:
        clickhouse_connect = _import_optional("clickhouse_connect")
    except ImportError as exc:
        raise RuntimeError("Install ClickHouse support: `pip install dot-apps[clickhouse]`") from exc

    client = clickhouse_connect.get_client(
        host=conn.host or "localhost",
        port=conn.port or 8123,
        username=conn.user or "default",
        password=conn.password or "",
        database=conn.database or "default",
    )
    if explain_only:
        try:
            client.query(f"EXPLAIN {sql}")
        except Exception as exc:
            raise _clean_explain_error(exc) from exc
        return [], [], 0, False
    res = client.query(sql)
    rows = [tuple(row) for row in itertools.islice(res.result_rows, row_limit + 1)]
    col_types = (
        [_sql_type_name_to_col_type(getattr(t, "name", t)) for t in getattr(res, "column_types", [])]
        if getattr(res, "column_types", None)
        else None
    )
    return rows_from_cursor_result(list(res.column_names), rows, row_limit=row_limit, col_types=col_types)
