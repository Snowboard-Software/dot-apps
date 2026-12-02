"""Per-backend parameter insertion adapters.

Each adapter takes a template (SQL string, API spec JSON, Looker dict, etc.)
plus the canonical param schema and values, and returns the concrete query
ready to run against its backend. Backend-specific escaping / NULL-handling
lives in the adapter, not in the shared model.
"""
