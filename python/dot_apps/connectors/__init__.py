"""Database and semantic layer connectors for dot-apps."""

from dot_apps.connectors.config import ConnectionConfig, ConnectionsRegistry
from dot_apps.connectors.malloy_executor import (
    MalloyEngineManager,
    MalloyEngineUnavailableError,
    execute_malloy,
    get_default_malloy_engine,
    is_malloy_engine_available,
    is_malloy_engine_disabled,
    malloy_model_fingerprint,
    resolve_malloy_config_path,
    synthesize_malloy_config_from_project,
)
from dot_apps.connectors.sql_executor import (
    DEFAULT_MAX_ROWS,
    QueryExecutionError,
    close_sql_pools,
    dialect_for_connection,
    execute_sql,
)

__all__ = [
    "DEFAULT_MAX_ROWS",
    "ConnectionConfig",
    "ConnectionsRegistry",
    "MalloyEngineManager",
    "MalloyEngineUnavailableError",
    "QueryExecutionError",
    "close_sql_pools",
    "dialect_for_connection",
    "execute_malloy",
    "execute_sql",
    "get_default_malloy_engine",
    "is_malloy_engine_available",
    "is_malloy_engine_disabled",
    "malloy_model_fingerprint",
    "resolve_malloy_config_path",
    "synthesize_malloy_config_from_project",
]
