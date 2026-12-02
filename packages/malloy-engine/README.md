# malloy-engine

A small, stateless HTTP engine that compiles and executes [Malloy](https://malloydata.dev)
against a customer warehouse. It is the execution engine behind Dot's Malloy
semantic-layer connector (`app/db_connectors/malloy_connector.py`). In Dot's containers it
runs in-process, launched by supervisord (`[program:malloy-engine]`) inside the dot-app image
on loopback `127.0.0.1:4040`, not as a separate `docker compose up malloy-engine` container.
Blue-green hosts bind it to `0.0.0.0` (`MALLOY_ENGINE_HOST`) because their chat-lane replica
containers reach the main container's engine over the Docker network. The port is not published
on the host. The engine keeps no credentials between requests: each request brings its own secrets
(a service-account key, a person's token), which live only as long as that request, and only
compiled models outlive it, under a server-keyed cache key.

## Why this exists

Malloy's runtime is JavaScript-only: there is no Python SDK. Rather than run the
full Malloy Publisher, we embed `@malloydata/malloy` directly (the approach proven
by [`malloydata/malloyyo`](https://github.com/malloydata/malloyyo), MIT, whose
`src/lib/malloy.ts` this is adapted from). The result is ~200 lines we fully control.

Design choices that differ from malloyyo (which is serverless):

- **Stateless per request, file map supplied by the caller.** Dot stays the source of
  truth for the `.malloy` model files and the warehouse secrets; it passes both on each
  call. Nothing is persisted here.
- **The warehouse connection comes from the model repo, not the request.** The file map
  must include a `malloy-config.json` (Malloy's official
  [connection config](https://docs.malloydata.dev/documentation/setup/config)); secrets
  are externalized as `{"env": "NAME"}` references, resolved per request from the
  `secrets` map. The shared `process.env` is never read or mutated for one, and a reference
  with no secret fails the request with `secret NAME was not provided`. References are
  substituted into the config before it is parsed, because Malloy's own `env` overlay cannot
  resolve them on JSON-typed properties such as BigQuery's `serviceAccountKey`.
- **The engine is shared and unsandboxed, so it limits what a config can reach on its host.**
  Only the `connections` section is honoured, and a `duckdb` connection keeps only
  `databasePath`, `threads` and `memoryLimit`, always read-only with external access off.
  Which configs are sent at all is decided by the caller (`validated_engine_config` in
  `app/db_connectors/malloy_connector.py`). Beyond loopback the server requires
  `MALLOY_ENGINE_TOKEN`, sent by callers as `X-Engine-Token`.
- **Compile errors are data, not failures.** They return `200 {ok:false,error}` so
  the Python connector can feed them into Dot's self-heal loop.
- **Compiled-model cache.** `cacheKey` (Dot passes its model version) memoizes the
  compiled model *including introspected warehouse schemas*, so repeat compiles never
  re-hit the warehouse. Callers that need to observe warehouse state (connect/sync
  validation) must omit `cacheKey`.

## API

`POST /introspect` `{files, entryPath?, secrets?, cacheKey?}`
→ `{ok, sources:[{name, description, primary_key, fields:[{name, kind, type, description, relationship?}], reads:{tables:[{connection, path}], opaque:[reason]}}]}`
`kind` ∈ `dimension | measure | view | join` (joins carry only `name` + `relationship`).
`reads` is every table the compiled source reads (its joins, views, composite members and query
sources included); `opaque` names what the engine cannot pin to a table (`.sql()`, raw SQL, a
wildcard path, a time zone or a field name, at any depth of its records and arrays, holding a quote,
a backslash, a backquote or a control character). A reason that comes from text an author wrote names
that text by a digest (`reads SQL text (sql 1a68...)`, the same for a moved line), so other SQL is
another reason; a wildcard's names its pattern, and the warehouse resolves which tables it matches at
each query, so groups set on such a source are held to its pattern, never to those tables. Dot gives a
managed source its tables' access.

`POST /compile` `{files, entryPath?, query, secrets?, cacheKey?, restricted?, sources?, governed?}` → `{ok, sql}`

`POST /run` `{files, entryPath?, query, secrets?, cacheKey?, rowLimit?, restricted?, labels?, sources?, governed?}` → `{ok, sql, rows, rowCount}`

A `restricted` query also refuses a cast to a quoted SQL type (`x::"T"`), a backquoted name holding a
quote, a backslash, a backquote or a control character (both read from Malloy's own tokens), a field
of a source it reads named that way by the model or the warehouse's schema, and a time zone, its own
or its lead source's, holding one of those: Malloy writes each into the SQL as typed (a name only in
places, such as an index query's field names and a Snowflake nest made only of measures). The
engine's DuckDB, Trino, Presto and Databricks dialects quote the field names Malloy's own write as
typed (a filtered join's packed joins, a nested query's last stage), and its BigQuery dialect the
field names of a record type a value is cast to (`x::{...}`). On Databricks, every compile refuses a
query nested in a nested query whose outer levels name a field with whitespace: Malloy reads that
stage's column aliases back out of its own SQL up to the last whitespace, and the rest of a name would
run as SQL. On PostgreSQL (and every warehouse reached as PostgreSQL), MySQL and Databricks, whether a
backslash in a SQL string escapes is a server setting (`standard_conforming_strings`,
`NO_BACKSLASH_ESCAPES`, `spark.sql.parser.escapedStringLiterals`), so a restricted query's SQL holds no
string with a backslash there, whether the query, a model field it reads or a row rule's values wrote
it (`unsafe-string`). MySQL's dialect writes a quote, a tab and a line break with a backslash, and
under `NO_BACKSLASH_ESCAPES` the quote after it ends the string, so there a string is checked as Malloy
writes it: none may hold a quote, a backslash, a tab or a line break. Every other text a query writes
reaches the SQL as a literal of its dialect (`test/restricted_query.test.js` holds each to it). With
`sources`, it may name only those model
sources: it is compiled once against the model with every other source and named query left out, and
naming one returns `{ok:false, error_type:"malloy_source_withheld", withheld:[name]}` before anything
else is compiled, so the error never tells what a withheld source holds.

`governed` (`[{source, path, line}]`) says where Dot put each row-ruled source's filtered definition
(`app/malloy_rls.py`): the query is refused with `{ok:false, error_type:"malloy_row_rule"}` unless the
compiled model resolves each `source` to the definition on that 0-based `line` of `path`, so a model
that hides the real definition from Dot's reading (a comment inside `source:`, an escaped name, a later
name of a `source:` list) cannot leave the rule in a comment. `path` is matched to the location as
Malloy reads its file (it records an imported file's URL decoded, so any directory name works), and the
text it compiled there must be `path`'s own: where two paths are one URL to Malloy (`a b` and `a%20b`,
`a\b` and `a/b`), it reads only the last one's, and a rule written in another is refused.

`labels` (Dot's `dot_*` audit fields) are added to every BigQuery job the run creates.
`rowLimit` defaults to 10,000; Dot sends the caller's own limit.

`GET /health` → `{ok:true}`

`restricted: true` compiles the query with Malloy's `loadRestrictedQuery`, which rejects
raw `connection.table()` / `connection.sql*()` / imports in the *query* text. Dot sets it
for every user-authored query, with `sources` (above), so a query can only reach the model's sources
its reader may read.

### Connection config (`malloy-config.json`, in the file map)

```jsonc
{
  "connections": {
    "pg": {
      "is": "postgres",
      "connectionString": { "env": "PG_CONNECTION_STRING" }
    }
  }
}
```

The connection name (`pg` above) must match the connection referenced in the `.malloy`
model (e.g. `source: x is pg.table('public.t')`). Postgres tables must be
schema-qualified (`public.fact_monthly_sales`). Registered types: postgres, foxdb,
dot_postgres, duckdb, bigquery, snowflake, mysql, trino/presto, databricks.

Managed FoxDB uses the `foxdb` type with a runtime-only `connectionString` and verified
TLS. It inherits the PostgreSQL dialect with a ten-second connection/handshake timeout;
the existing `postgres` type is unchanged.

A managed project on one of Dot's PostgreSQL connections (postgres, supabase, neon) uses
`dot_postgres` (`src/dot_postgres_connection.js`), which only Dot writes: a repository's own
config cannot name it. It takes `host`, `port`, `databaseName`, `username`, the `password`
secret, `sslMode` and, behind a workspace VPN, the `vpn` secret. Sessions follow Dot's own
connector: libpq's meaning of each `sslMode` (require, prefer and allow encrypt without checking
the certificate; verify-ca and verify-full check it against the runtime CA bundle), Dot's
connect timeout and `statement_timeout` (behind a pooler that refuses startup settings, each
query is a transaction that sets the timeout and UTC for itself), and, behind a VPN, one
stream per session from the VPN broker (`/run/dot-vpn/broker.sock`), signed with the key every
app container mounts, as `app/vpn_client.VpnTunnel` opens one.

BigQuery takes the whole service-account key under `serviceAccountKey`; the secret holds
the key file's JSON text, which is parsed on the way in. Property names outside a
warehouse's registered set are dropped by Malloy's schema, so a misspelling like
`serviceAccountKeyJson` silently leaves the connection unauthenticated.

```jsonc
{
  "connections": {
    "bq": {
      "is": "bigquery",
      "projectId": "my-project",
      "serviceAccountKey": { "env": "BIGQUERY_CREDENTIALS_JSON" }
    }
  }
}
```

Dot's `bigquery` type (`src/bigquery_connection.js`) adds two properties to upstream's.
`accessToken` (a secret) is the asking person's delegated token: when it is set, every job,
stream, temporary table and dry run runs with it, while table and SQL-block schemas keep the
service account. `labels` (JSON) are added to every job. It also drops upstream's silent
25 GiB `maximumBytesBilled` default, since Dot's native BigQuery SQL is uncapped; a config
that sets `maximumBytesBilled` keeps its cap. And it writes a two-part `dataset.table` path
with `projectId` in front: upstream reads the table's schema from `projectId` but leaves the
path bare in the SQL, which BigQuery then reads in the billing project (`billingProjectId`).

## Run locally

```bash
npm install
npm start                       # listens on :4040
FOXDB_TOKEN=dot_..._... npm test # gated integration test against live FoxDB
```
