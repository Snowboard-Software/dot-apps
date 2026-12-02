"""Direct SQL execution across DuckDB, Postgres, BigQuery, Snowflake, and ClickHouse."""

from __future__ import annotations

import atexit
import itertools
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
                try:
                    stale.close()
                except Exception:
                    pass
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
            try:
                con.close()
            except Exception:
                pass


_DUCKDB_POOL = _DuckDBPool()


def close_sql_pools() -> None:
    _DUCKDB_POOL.close_all()


def infer_column_type(value: Any) -> str:
    if value is None:
        return "text"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, (int, float, Decimal)):
        return "number"
    if isinstance(value, (datetime, date)):
        return "date"
    return "text"


def _duckdb_type_to_col_type(raw_type: str) -> str:
    t = (raw_type or "").upper()
    if any(k in t for k in ("INT", "DECIMAL", "NUMERIC", "DOUBLE", "FLOAT", "REAL", "HUGEINT")):
        return "number"
    if "BOOL" in t:
        return "boolean"
    if any(k in t for k in ("DATE", "TIME", "TIMESTAMP")):
        return "date"
    return "text"


def rows_from_cursor_result(
    col_names: list[str],
    raw_rows: list[tuple[Any, ...]],
    row_limit: int = DEFAULT_MAX_ROWS,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    truncated = len(raw_rows) > row_limit
    sliced = raw_rows[:row_limit]
    dict_rows: list[dict[str, Any]] = []
    sample_values: dict[str, Any] = {}
    for row in sliced:
        rec: dict[str, Any] = {}
        for idx, name in enumerate(col_names):
            val = to_jsonable(row[idx])
            rec[name] = val
            if name not in sample_values and val is not None:
                sample_values[name] = row[idx]
        dict_rows.append(rec)
    columns = [ColumnDef(name=name, type=infer_column_type(sample_values.get(name))) for name in col_names]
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
            working_dir=working_dir,
            workspace_root=workspace_root,
        )
    if kind in {"postgres", "postgresql", "redshift"}:
        return _execute_postgres(conn, sql, row_limit=row_limit, explain_only=explain_only)
    if kind == "bigquery":
        return _execute_bigquery(conn, sql, row_limit=row_limit, explain_only=explain_only)
    if kind == "snowflake":
        return _execute_snowflake(conn, sql, row_limit=row_limit, explain_only=explain_only)
    if kind == "clickhouse":
        return _execute_clickhouse(conn, sql, row_limit=row_limit, explain_only=explain_only)
    raise ValueError(f"Unsupported SQL connection type: '{conn.type}'")


def _execute_duckdb(
    conn: ConnectionConfig,
    sql: str,
    registry: ConnectionsRegistry,
    *,
    row_limit: int,
    explain_only: bool,
    working_dir: Path | None,
    workspace_root: Path | None = None,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    db_path = conn.path or ":memory:"
    if db_path != ":memory:":
        resolved = registry.resolve_path(db_path)
        db_path = str(resolved)
    read_only = bool(conn.read_only and db_path != ":memory:")
    cur = _DUCKDB_POOL.cursor(db_path, read_only)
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
                cols = [ColumnDef(name=str(r[0]), type=_duckdb_type_to_col_type(str(r[1]))) for r in desc_rows]
                return cols, [], 0, False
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
        raw_rows = res.fetchmany(row_limit + 1)
        return rows_from_cursor_result(col_names, raw_rows, row_limit=row_limit)
    finally:
        cur.close()


def _execute_postgres(
    conn: ConnectionConfig,
    sql: str,
    *,
    row_limit: int,
    explain_only: bool,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    try:
        import psycopg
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
    with psycopg.connect(dsn, **kwargs) if dsn else psycopg.connect(**kwargs) as pg:
        with pg.cursor() as cur:
            if explain_only:
                try:
                    cur.execute(f"EXPLAIN {sql}")
                except Exception as exc:
                    raise _clean_explain_error(exc) from exc
                return [], [], 0, False
            cur.execute(sql)
            if cur.description is None:
                return [], [], 0, False
            col_names = [d.name for d in cur.description]
            raw_rows = cur.fetchmany(row_limit + 1)
            return rows_from_cursor_result(col_names, raw_rows, row_limit=row_limit)


def _execute_bigquery(
    conn: ConnectionConfig,
    sql: str,
    *,
    row_limit: int,
    explain_only: bool,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    try:
        from google.cloud import bigquery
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
        cols = [ColumnDef(name=field.name, type="text") for field in (job.schema or [])]
        return cols, [], 0, False
    result = job.result(max_results=row_limit + 1)
    col_names = [field.name for field in result.schema]
    raw_rows = [tuple(row.values()) for row in itertools.islice(result, row_limit + 1)]
    return rows_from_cursor_result(col_names, raw_rows, row_limit=row_limit)


def _execute_snowflake(
    conn: ConnectionConfig,
    sql: str,
    *,
    row_limit: int,
    explain_only: bool,
) -> tuple[list[ColumnDef], list[dict[str, Any]], int, bool]:
    try:
        import snowflake.connector
    except ImportError as exc:
        raise RuntimeError("Install Snowflake support: `pip install dot-apps[snowflake]`") from exc

    sf = snowflake.connector.connect(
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
        col_names = [d[0] for d in cur.description]
        raw_rows = cur.fetchmany(row_limit + 1)
        return rows_from_cursor_result(col_names, raw_rows, row_limit=row_limit)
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
        import clickhouse_connect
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
    rows = list(itertools.islice(res.result_rows, row_limit + 1))
    return rows_from_cursor_result(list(res.column_names), rows, row_limit=row_limit)
