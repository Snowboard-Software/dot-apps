// Copyright (c) Dot. Malloy compile/execute engine.
// Adapted from malloydata/malloyyo (MIT) src/lib/malloy.ts: embeds @malloydata/malloy
// as a library to introspect, compile, and run Malloy against a warehouse.
//
// The warehouse connection is defined by the model repo's malloy-config.json (dialect +
// connection details). Secrets are externalized via {"env":"NAME"} and substituted per request
// from the caller's `secrets`, so the shared process.env is never read or mutated (this server
// is long-running and serves many tenants). See https://docs.malloydata.dev/documentation/setup/config

import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import * as malloy from "@malloydata/malloy";
// Side-effect imports: each registers the config connection type(s) named in the comment,
// so a repo's malloy-config.json can target any of these warehouses via "is": "<type>".
import "./postgres_connection.js"; // postgres (upstream's, with an error listener on every client)
import "./duckdb_connection.js"; // duckdb (coordinated native instance lifecycle)
import "./bigquery_connection.js"; // bigquery (the asking person's token for rows, job labels, no silent byte cap)
import "@malloydata/db-snowflake"; // snowflake
import "@malloydata/db-mysql"; // mysql
import "@malloydata/db-trino"; // trino + presto
import "@malloydata/db-databricks"; // databricks

// Malloy's own lexer and the token stream its parser reads, which its package does not export: Dot
// reads a restricted query's tokens exactly as Malloy will compile them (`queryTokens`).
const malloyRequire = createRequire(createRequire(import.meta.url).resolve("@malloydata/malloy/package.json"));
const { MalloyLexer } = malloyRequire("./dist/lang/lib/Malloy/MalloyLexer.js");
const { makeMalloyParser } = malloyRequire("./dist/lang/run-malloy-parser.js");
const { Token } = malloyRequire("antlr4ts");
const { PrestoDialect } = malloyRequire("./dist/dialect/trino/trino.js");
const { QueryQuery } = malloyRequire("./dist/model/query_query.js");
const { FieldInstanceResult } = malloyRequire("./dist/model/field_instance.js");
const { MalloyCompileError } = malloyRequire("./dist/model/malloy_compile_error.js");
const { PreparedQuery } = malloyRequire("./dist/api/foundation/core.js");

// Where Malloy's own dialects write a name into the SQL as typed, Dot's quote it. A name holding SQL
// (`x) AS y, ...`, from a query, a model or a table's columns) otherwise runs as SQL. Two dialect
// methods get a source's field names as typed (`getDialectFieldList`): the struct a joined source is
// packed into (the joins of a filtered join) and the last stage of a nested query. DuckDB writes
// those names unquoted, and so do Trino and Presto (and Databricks in the second), which Git-connected
// models can use. BigQuery writes the field names of the record type a value is cast to unquoted
// (below). Every other place Malloy writes a name quotes it or writes it into a string literal, where
// a name that could end the string is refused (`UNSAFE_NAME`).
class QuotingDuckDBDialect extends malloy.DuckDBDialect {
  sqlSelectAliasAsStruct(alias, dialectFieldList) {
    const quoted = dialectFieldList.map((field) => ({ ...field, sqlOutputName: this.sqlQuoteIdentifier(field.sqlOutputName) }));
    return super.sqlSelectAliasAsStruct(alias, quoted);
  }

  // DuckDB quotes the fields of this one itself, but not the names it orders them by.
  sqlCreateFunctionCombineLastStage(lastStageName, dialectFieldList, orderBy) {
    const quoted = orderBy?.map(({ field, ...ordering }) => ({
      ...ordering,
      field: this.sqlQuoteIdentifier(typeof field === "string" ? field : dialectFieldList[field].sqlOutputName),
    }));
    return super.sqlCreateFunctionCombineLastStage(lastStageName, dialectFieldList, quoted);
  }
}

function quotedColumns(dialect, dialectFieldList) {
  return dialectFieldList.map((field) => ({
    ...field,
    sqlExpression: dialect.sqlQuoteIdentifier(field.sqlExpression),
    sqlOutputName: dialect.sqlQuoteIdentifier(field.sqlOutputName),
  }));
}

// Trino and Presto write both lists as typed; Databricks quotes the first itself.
function quotingColumns(Dialect, { struct }) {
  return class extends Dialect {
    sqlSelectAliasAsStruct(alias, dialectFieldList) {
      return super.sqlSelectAliasAsStruct(alias, struct ? quotedColumns(this, dialectFieldList) : dialectFieldList);
    }

    sqlCreateFunctionCombineLastStage(lastStageName, dialectFieldList, orderBy) {
      return super.sqlCreateFunctionCombineLastStage(lastStageName, quotedColumns(this, dialectFieldList), orderBy);
    }
  };
}

// A cast to a Malloy record type, or to an array of records (`x::{...}`, in a query or a model),
// names its fields in the SQL type it casts to: `STRUCT<name type>`, which BigQuery's own dialect
// writes unquoted. The other dialects quote them, or name none (MySQL casts a record to JSON, and
// PostgreSQL refuses the cast).
class QuotingStandardSQLDialect extends malloy.StandardSQLDialect {
  malloyTypeToSQLType(malloyType) {
    if (!Array.isArray(malloyType.fields)) return super.malloyTypeToSQLType(malloyType);
    const fields = malloyType.fields.map((field) => ({ ...field, name: this.sqlQuoteIdentifier(field.name) }));
    return super.malloyTypeToSQLType({ ...malloyType, fields });
  }
}

// On three dialects whether a backslash in a SQL string escapes is the warehouse's own setting:
// PostgreSQL's standard_conforming_strings (on every warehouse Dot reaches as PostgreSQL), MySQL's
// NO_BACKSLASH_ESCAPES and Databricks' spark.sql.parser.escapedStringLiterals. Malloy writes each
// string for the default, so under the other setting a backslash in one ends it early, and the text
// after it, a restricted query's own among it, runs as SQL that reads any table. So the SQL of a
// restricted query (`strictStrings`) holds no string with a backslash on them, whether the query, the
// model or a row rule's values wrote it. MySQL's own dialect writes a quote, a tab and a line break
// with a backslash too, and under NO_BACKSLASH_ESCAPES that backslash is a character of its own and the
// quote after it ends the string, so there the string is checked as Malloy writes it (`written`), not
// only its value. Databricks writes them the same way, but its lexer always reads a backslash with the
// character after it, so no quote ends a string there; its setting decides only what a backslash
// means. Every string Malloy writes passes through these two methods, a LIKE pattern included; the
// others it writes as typed are names and time zones, which hold no backslash or quote (`UNSAFE_NAME`,
// `SAFE_TIME_ZONE`).
let refusingBackslashes = false;

const BACKSLASH_VALUE =
  "This query's SQL would hold a string with a backslash, from the query or the model fields it reads, and " +
  "on this warehouse a server setting decides whether a backslash ends a string in SQL. Write it without a " +
  "backslash (in a regular expression, [.] for a dot and [0-9] for a digit).";
const BACKSLASH_WRITTEN =
  "This query's SQL would hold a string with a quote, a backslash, a tab or a line break, from the query or " +
  "the model fields it reads, which Malloy writes into this warehouse's SQL with a backslash, and a server " +
  "setting decides whether a backslash ends a string there. Write it without them (to match text around a " +
  "quote, use ~ with % in its place).";

function refuseBackslash(text, message) {
  if (refusingBackslashes && String(text).includes("\\")) throw new MalloyCompileError(message, "unsafe-string");
}

function refusingBackslashStrings(Dialect, { written = false } = {}) {
  const check = (literal, sql) => refuseBackslash(written ? sql : literal, written ? BACKSLASH_WRITTEN : BACKSLASH_VALUE);
  return class extends Dialect {
    sqlLiteralString(literal) {
      const sql = super.sqlLiteralString(literal);
      check(literal, sql);
      return sql;
    }

    sqlLiteralRegexp(literal) {
      const sql = super.sqlLiteralRegexp(literal);
      check(literal, sql);
      return sql;
    }
  };
}

for (const dialect of [
  new QuotingDuckDBDialect(),
  new QuotingStandardSQLDialect(),
  new (quotingColumns(malloy.TrinoDialect, { struct: true }))(),
  new (quotingColumns(PrestoDialect, { struct: true }))(),
  new (refusingBackslashStrings(quotingColumns(malloy.DatabricksDialect, { struct: false })))(),
  new (refusingBackslashStrings(malloy.PostgresDialect))(),
  new (refusingBackslashStrings(malloy.MySQLDialect, { written: true }))(),
]) {
  malloy.registerDialect(dialect);
}

// The prepared restricted queries whose SQL is written with `refusingBackslashes` set. Malloy writes
// a query's SQL in one synchronous call, so no other request's runs inside it.
const strictStrings = new WeakSet();
const prepareResult = PreparedQuery?.prototype?.getPreparedResult;
if (typeof prepareResult !== "function") {
  throw new Error("Malloy no longer writes a query's SQL where Dot checks its strings.");
}

PreparedQuery.prototype.getPreparedResult = function getPreparedResult(...args) {
  if (!strictStrings.has(this)) return prepareResult.apply(this, args);
  const outer = refusingBackslashes;
  refusingBackslashes = true;
  try {
    return prepareResult.apply(this, args);
  } finally {
    refusingBackslashes = outer;
  }
};

// A dialect whose SELECT reads its own column aliases (Databricks) adds a stage to a query nested in
// a nested query, and Malloy builds that stage's column list by reading each alias back out of the
// SQL it wrote for the column, up to the last whitespace (`as\s+(\S+)\s*$`, in
// QueryQuery.generateSQLDepthN). A quoted alias holding whitespace comes back as its last word,
// written into the SQL bare: `x as *, (SELECT ...) AS y--` runs as SQL. No quoting keeps whitespace
// out of a name, so the stage is refused for one, from the names Malloy resolved, wherever the query,
// the model or the table's schema named them.
const WHITESPACE = /\s/;
const writeNestedStage = QueryQuery.prototype.generateSQLDepthN;
if (typeof writeNestedStage !== "function") {
  throw new Error("Malloy no longer writes a nested query's stages where Dot checks their column names.");
}

// The names the stage of `depth` writes as column aliases, as Malloy visits them: every field of the
// levels above it and each query nested at it.
function stageColumnNames(resultSet, depth, names = []) {
  for (const [name, field] of resultSet.allFields) {
    if (!(field instanceof FieldInstanceResult) || field.depth === depth) names.push(name);
    else if (field.depth < depth) stageColumnNames(field, depth, names);
  }
  return names;
}

QueryQuery.prototype.generateSQLDepthN = function generateSQLDepthN(depth, ...rest) {
  if (this.parent.dialect.hasLateralColumnAliasInSelect) {
    const spaced = stageColumnNames(this.rootResult, depth).find((name) => WHITESPACE.test(name));
    if (spaced !== undefined) {
      throw new MalloyCompileError(
        `This query nests a query in a nested query and names a field ${JSON.stringify(spaced.slice(0, 80))} ` +
          "with whitespace, which Malloy would write into the warehouse's SQL as typed there. Name it with " +
          "letters, digits and underscores (rename: in the model).",
        "unsafe-name",
      );
    }
  }
  return writeNestedStage.call(this, depth, ...rest);
};

const DEFAULT_ROW_LIMIT = 10_000;
// Bounded by entry count only, and a cached ModelDef embeds every table schema it
// touched -- so the real ceiling is this count times the widest model in the repo.
const MAX_MODEL_CACHES = Math.max(1, Number(process.env.MALLOY_MAX_MODEL_CACHES) || 16);
const CONFIG_FILE = "malloy-config.json";

// DuckDB extension autoloading needs a writable HOME.
if (!process.env.HOME) process.env.HOME = "/tmp";

// Compiled-model caches, keyed by the caller-supplied model version. A hit skips
// parse/translate AND schema introspection (the cached ModelDef embeds table schemas),
// so repeat compiles are near-instant and never re-hit the warehouse.
const modelCaches = new Map();

function cacheManagerFor(key) {
  if (!key) return undefined;
  const hit = modelCaches.get(key);
  if (hit) {
    modelCaches.delete(key);
    modelCaches.set(key, hit); // LRU bump
    return hit;
  }
  const cm = new malloy.CacheManager(new malloy.InMemoryModelCache());
  if (modelCaches.size >= MAX_MODEL_CACHES) {
    modelCaches.delete(modelCaches.keys().next().value);
  }
  modelCaches.set(key, cm);
  return cm;
}

function fileUrl(path) {
  return new URL(`file:///${String(path).replace(/^\//, "")}`);
}

// The URL map's key of the file Malloy compiled at a location it recorded, or undefined. Malloy
// records an imported file's URL decoded (`file:///malloy/my parts/x.malloy`) and the entry's as it
// was given, and reads the file at either as `new URL(location)`.
function fileKey(location) {
  try {
    return new URL(location).toString();
  } catch {
    return undefined;
  }
}

// Split the file map into the Malloy URL map and the malloy-config.json (config, not a source).
function splitFiles(files) {
  const urlMap = new Map();
  let configJson;
  for (const [path, content] of Object.entries(files ?? {})) {
    if (path === CONFIG_FILE) configJson = content;
    else urlMap.set(fileUrl(path).toString(), content);
  }
  return { urlMap, configJson };
}

function envRefName(node) {
  const keys = Object.keys(node);
  return keys.length === 1 && keys[0] === "env" && typeof node.env === "string" ? node.env : undefined;
}

// A json-typed property's secret is pasted JSON text (a service-account key file) and wants
// the parsed object; any other property's secret is the string it says it is, even when that
// string happens to parse as JSON (a password spelled like "{}" stays a password).
function secretAsConfigValue(secret, jsonTyped) {
  if (!jsonTyped || typeof secret !== "string") return secret;
  try {
    return JSON.parse(secret);
  } catch {
    return secret;
  }
}

function substituteRefs(node, secrets, jsonTyped) {
  if (Array.isArray(node)) return node.map((item) => substituteRefs(item, secrets, jsonTyped));
  if (node === null || typeof node !== "object") return node;
  const name = envRefName(node);
  if (name !== undefined) {
    const secret = secrets && Object.hasOwn(secrets, name) ? secrets[name] : undefined;
    if (secret === undefined || secret === null || secret === "") throw new Error(`secret ${name} was not provided`);
    return secretAsConfigValue(secret, jsonTyped);
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, substituteRefs(value, secrets, jsonTyped)]));
}

function jsonTypedPropertyNames(connectionType) {
  const properties = malloy.getConnectionProperties(connectionType) ?? [];
  return new Set(properties.filter((property) => property.type === "json").map((property) => property.name));
}

function resolveConnectionEntry(entry, secrets) {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return substituteRefs(entry, secrets, false);
  const jsonProperties = jsonTypedPropertyNames(entry.is);
  return Object.fromEntries(
    Object.entries(entry).map(([key, value]) => [key, substituteRefs(value, secrets, jsonProperties.has(key))]),
  );
}

// MalloyConfig's `env` overlay only resolves {"env":"NAME"} for string-typed connection
// properties. For json-typed ones (BigQuery's serviceAccountKey) a reference is
// indistinguishable from a JSON literal, so it reaches the driver unresolved and the driver
// falls back to application-default credentials. Substituting before MalloyConfig parses the
// config makes env references work for every property type; each connector's registered
// property types decide which secrets are parsed as JSON. Returns a new tree, and throws
// naming the first reference whose secret is missing or empty.
export function resolveEnvRefs(config, secrets) {
  if (!isRecord(config)) return substituteRefs(config, secrets, false);
  return Object.fromEntries(
    Object.entries(config).map(([key, value]) => {
      if (key === "connections" && value !== null && typeof value === "object" && !Array.isArray(value)) {
        return [
          key,
          Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, resolveConnectionEntry(entry, secrets)])),
        ];
      }
      return [key, substituteRefs(value, secrets, false)];
    }),
  );
}

// Dot's audit fields ride on every BigQuery job a request runs, beside any labels the config sets.
export function withJobLabels(config, labels) {
  if (!labels || typeof labels !== "object" || !Object.keys(labels).length) return config;
  if (config === null || typeof config !== "object" || typeof config.connections !== "object") return config;
  const connections = Object.fromEntries(
    Object.entries(config.connections ?? {}).map(([name, entry]) => [
      name,
      entry?.is === "bigquery" ? { ...entry, labels: { ...(entry.labels ?? {}), ...labels } } : entry,
    ]),
  );
  return { ...config, connections };
}

// A per-person BigQuery binding names the asking person's token. A call with no person (sync,
// validation, sampling) sends it empty on purpose and reads as the service account, as native
// BigQuery does; every other empty secret still refuses the call.
export function withoutEmptyAccessToken(connections, secrets) {
  if (!isRecord(connections)) return connections;
  return Object.fromEntries(
    Object.entries(connections).map(([name, entry]) => {
      const ref = isRecord(entry) && entry.is === "bigquery" && isRecord(entry.accessToken) ? envRefName(entry.accessToken) : undefined;
      // A non-empty token is used; an absent one is left for substitution to refuse.
      if (ref === undefined || secrets?.[ref] !== "") return [name, entry];
      const { accessToken: _token, ...serviceAccount } = entry;
      return [name, serviceAccount];
    }),
  );
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Malformed JSON stays a string: MalloyConfig reports it with the parse position.
function parseConfig(configJson) {
  if (typeof configJson !== "string") return configJson;
  try {
    return JSON.parse(configJson);
  } catch {
    return configJson;
  }
}

// Build a per-request Runtime from the repo files, and the URL map it reads them from. The
// connection comes entirely from malloy-config.json; `secrets` resolves its {"env":"NAME"}
// references. Caller must cleanup().
function buildRuntime(files, secrets, cacheKey, labels) {
  const { urlMap, configJson } = splitFiles(files);
  if (!configJson) {
    throw new Error(
      `${CONFIG_FILE} not found in the repo. It must define the warehouse connection. ` +
        `See https://docs.malloydata.dev/documentation/setup/config`,
    );
  }
  const parsed = parseConfig(configJson);
  // Only `connections` is honoured: includeDefaultConnections fabricates connections nobody
  // declared, and the other sections name paths.
  const configSource = isRecord(parsed)
    ? withJobLabels(
        resolveEnvRefs({ connections: withoutEmptyAccessToken(parsed.connections ?? {}, secrets) }, secrets),
        labels,
      )
    : parsed;
  // An explicit overlay replaces Malloy's default, which reads process.env.
  const config = new malloy.MalloyConfig(configSource, { overlays: { env: () => undefined } });
  const fatal = (config.log ?? []).filter((e) => e.severity === "error");
  if (fatal.length) throw new Error(`Invalid ${CONFIG_FILE}: ${fatal.map((e) => e.message).join("; ")}`);
  const urlReader = new malloy.InMemoryURLReader(urlMap);
  const runtime = new malloy.Runtime({ config, urlReader, cacheManager: cacheManagerFor(cacheKey) });
  return { runtime, urlMap, cleanup: () => Promise.resolve(runtime.shutdown("close")).catch(() => {}) };
}

function annotationText(obj) {
  try {
    return obj?.annotations?.forRoute?.('"')?.[0]?.content?.trim() ?? null;
  } catch {
    return null;
  }
}

// Classify each field as dimension / measure / view / join (mirrors malloyyo serializeFields).
function serializeFields(explore) {
  return explore.allFields.map((f) => {
    const description = annotationText(f);
    if (f.isQueryField?.()) return { name: f.name, kind: "view", description };
    if (f.isExploreField?.()) {
      // Only name + relationship are consumed downstream (malloy_connector.get_tables_in_schema),
      // so we deliberately do NOT recurse into the join's own fields.
      return { name: f.name, kind: "join", description, relationship: f.joinRelationship };
    }
    const isMeasure = f.isAtomicField?.() && f.isCalculation?.();
    return {
      name: f.name,
      kind: isMeasure ? "measure" : "dimension",
      type: f.isAtomicField?.() ? f.type : undefined,
      description,
    };
  });
}

// Dot gives each source the access of the warehouse tables it reads, so what a source reads comes
// from its compiled definition, never from the model's text. Anything Dot cannot pin to an exact
// table is named in `opaque` instead, and Dot then keeps the source closed until someone sets its
// groups. Malloy's own Explore.collectSourceComponents walks the same shapes, more leniently.
const OPAQUE_SOURCE_TYPES = new Map([
  ["sql_select", "reads SQL text"],
  ["virtual", "is a virtual source"],
  ["nest_source", "reads a nested query"],
  ["finalize", "reads a finalized query"],
  ["query_result", "reads a query result"],
]);
const RAW_SQL = "uses raw SQL";
const UNVERIFIED_TIME_ZONE = "sets a time zone Dot cannot verify";
// A BigQuery wildcard path reads every table it matches.
const WILDCARD_PATH = /[*?[\]{}]/;
// Every dialect writes a time zone into the SQL inside a quoted string, as typed, and Malloy accepts
// any text there (luxon never refuses a zone). Only a quote, a backslash or a control character can
// end that string, and no zone (America/New_York, Etc/GMT+5, UTC+05:30) holds one.
const SAFE_TIME_ZONE = /^[^'"`\\\u0000-\u001f\u007f]+$/;
const TIME_ZONE_KEYS = ["queryTimezone", "timezone"];
// What can end a quoted SQL string or identifier, or a line of SQL: a quote, a backslash, a
// backquote or a control character (line and paragraph separators included). Malloy writes some
// names into the warehouse's SQL inside a string literal unescaped (the index stage's field names
// and paths, Snowflake's fallback for a nest made only of measures), so a name holding one can carry
// a subquery.
const UNSAFE_NAME = /['"`\\\u0000-\u001f\u007f\u2028\u2029]/;
const UNVERIFIED_NAME = "has a field name Malloy can write into SQL as typed";
// The lists of field definitions a compiled source or query holds: a source's, a record's or an
// array's fields, a query's (or a view's) own, and those a query's `extend` adds.
const FIELD_LISTS = ["fields", "queryFields", "extendSource"];

function unsafeTimeZone(node) {
  return TIME_ZONE_KEYS.some((key) => typeof node[key] === "string" && !SAFE_TIME_ZONE.test(node[key]));
}

// The name Malloy writes for a field definition: a joined source's join name, any other field's own
// (renamed or as the model or the table's schema names it).
function fieldName(field) {
  if (field === null || typeof field !== "object") return undefined;
  const name = malloy.isSourceDef(field) ? field.as : (field.as ?? field.name);
  return typeof name === "string" ? name : undefined;
}

// Every name in a compiled definition (`root`, and the sources it names, resolved from `contents`)
// that could end a quoted SQL string (`UNSAFE_NAME`): the names of its fields and of its joins',
// records', arrays' and views' at any depth, and the paths it reads them by.
function unsafeFieldNames(root, contents = {}, seen = new WeakSet()) {
  const names = [];
  const stack = [root];
  while (stack.length) {
    const value = stack.pop();
    if (value === null || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      stack.push(...value);
      continue;
    }
    for (const key of FIELD_LISTS) {
      for (const field of Array.isArray(value[key]) ? value[key] : []) {
        const name = fieldName(field);
        if (name !== undefined && UNSAFE_NAME.test(name)) names.push(name);
      }
    }
    if (Array.isArray(value.path)) names.push(...value.path.filter((part) => typeof part === "string" && UNSAFE_NAME.test(part)));
    if (typeof value.structRef === "string" && Object.hasOwn(contents, value.structRef)) stack.push(contents[value.structRef]);
    stack.push(...Object.values(value));
  }
  return names;
}

function unsafeFieldName(root, contents = {}) {
  return unsafeFieldNames(root, contents)[0] ?? null;
}

// A compiled definition as text, without where the model wrote it: a line added above it changes
// nothing, a change to what it says changes the text.
function definitionText(value) {
  return JSON.stringify(value, (key, child) => (key === "at" || key === "location" ? undefined : child)) ?? "";
}

// What an author wrote into the SQL anywhere in a definition, which Dot cannot tell what it reads by,
// added to `found`: a `fn!()` call or a `sql_*` function (both compile to a genericSQLExpr) and a raw
// cast type (`x::"..."`) are raw SQL (`raw`, each as its text), and so is a time zone that is not one
// (`zones`). A built-in function call carries its dialects' own SQL (`overload`), which no author wrote.
function rawSQLIn(root, scanned, found) {
  const stack = [root];
  while (stack.length) {
    const value = stack.pop();
    if (value === null || typeof value !== "object" || scanned.has(value)) continue;
    scanned.add(value);
    if (Array.isArray(value)) {
      stack.push(...value);
      continue;
    }
    if (value.node === "genericSQLExpr" || (value.node === "cast" && typeof value.dstSQLType === "string")) {
      found.raw.push(definitionText(value));
      continue;
    }
    found.zones.push(...TIME_ZONE_KEYS.map((key) => value[key]).filter((zone) => typeof zone === "string" && !SAFE_TIME_ZONE.test(zone)));
    for (const [key, child] of Object.entries(value)) {
      if (!(key === "overload" && value.node === "function_call")) stack.push(child);
    }
  }
}

// An opaque reason that names the text Dot could not pin behind it, by a digest of it. Dot keeps groups
// set on a source's Access tab only while every reason it cannot pin is one they were set for
// (`seal_holds` in app/malloy_access.py), so the same words over new SQL must be a new reason. The
// texts are digested as a sorted set: the order Malloy compiled them in decides nothing.
function identified(reason, texts) {
  const digest = createHash("sha256").update(JSON.stringify([...new Set(texts)].sort())).digest("hex");
  return `${reason} (sql ${digest.slice(0, 32)})`;
}

// `{tables: [{connection, path}], opaque: [reason, ...]}` for a compiled source: every table it,
// its joins (at any depth), its views' query-level joins, its composite members and the sources
// its queries read. `contents` resolves a query that names its source instead of carrying it. A
// reason Dot cannot pin that comes from text an author wrote (SQL, a raw expression or cast, a time
// zone, a field name) names that text (`identified`); a wildcard names its pattern.
export function sourceReads(structDef, contents = {}) {
  const tables = new Map();
  const opaque = new Set();
  const walked = new Set();
  const scanned = new WeakSet();
  const namesChecked = new WeakSet();
  const found = { raw: [], zones: [], names: [] };

  function source(def) {
    if (typeof def === "string") {
      const resolved = Object.hasOwn(contents, def) ? contents[def] : undefined;
      if (!resolved || !malloy.isSourceDef(resolved)) {
        opaque.add(`reads ${def}, which Dot could not resolve`);
        return;
      }
      def = resolved;
    }
    if (def === null || typeof def !== "object") {
      opaque.add("reads a source Dot could not resolve");
      return;
    }
    if (walked.has(def)) return;
    walked.add(def);
    rawSQLIn(def, scanned, found);
    found.names.push(...unsafeFieldNames(def, contents, namesChecked));
    if (def.type === "table") {
      const path = def.tablePath;
      if (typeof path !== "string" || !path || typeof def.connection !== "string") {
        opaque.add("reads a table Dot could not name");
      } else if (WILDCARD_PATH.test(path)) {
        opaque.add(`reads every table matching ${path}`);
      } else {
        tables.set(`${def.connection}\0${path}`, { connection: def.connection, path });
      }
    } else if (def.type === "composite") {
      for (const member of def.sources ?? []) source(member);
    } else if (def.type === "query_source") {
      query(def.query);
    } else if (def.type === "sql_select") {
      // The SQL it sends, not the schema the warehouse gives back for it.
      opaque.add(identified(OPAQUE_SOURCE_TYPES.get(def.type), [definitionText([def.connection, def.selectStr, def.selectSegments ?? null])]));
    } else {
      opaque.add(identified(OPAQUE_SOURCE_TYPES.get(def.type) ?? `reads a ${def.type} source`, [definitionText(def)]));
    }
    fields(def.fields);
  }

  function fields(list) {
    for (const field of list ?? []) {
      if (field?.type === "turtle") pipeline(field.pipeline);
      // A record or an array is nested data of the table that holds it.
      else if (malloy.isJoined(field) && field.type !== "record" && field.type !== "array") source(field);
    }
  }

  function query(def) {
    if (def === null || typeof def !== "object") {
      opaque.add("reads a query Dot could not resolve");
      return;
    }
    rawSQLIn(def, scanned, found);
    source(def.structRef);
    if (def.compositeResolvedSourceDef) source(def.compositeResolvedSourceDef);
    pipeline(def.pipeline);
  }

  function pipeline(segments) {
    for (const segment of segments ?? []) {
      if (segment?.type === "raw") opaque.add(identified(OPAQUE_SOURCE_TYPES.get("sql_select"), [definitionText(segment)]));
      fields(segment?.extendSource);
      fields(segment?.queryFields);
    }
  }

  source(structDef);
  if (found.raw.length) opaque.add(identified(RAW_SQL, found.raw));
  if (found.zones.length) opaque.add(identified(UNVERIFIED_TIME_ZONE, found.zones));
  if (found.names.length) opaque.add(identified(UNVERIFIED_NAME, found.names));
  return { tables: [...tables.values()], opaque: [...opaque] };
}

export async function introspect({ files, entryPath = "index.malloy", secrets, cacheKey }) {
  const { runtime, cleanup } = buildRuntime(files, secrets, cacheKey);
  try {
    let model;
    try {
      model = await runtime.getModel(fileUrl(entryPath));
    } catch (error) {
      // A model's own authoring errors are safe to show its author; a schema or
      // connection failure keeps its raw message on the internal error path.
      throw queryCompilationError(error, files, secrets);
    }
    const contents = model._modelDef?.contents ?? {};
    const sources = model.explores.map((e) => ({
      name: e.name,
      description: annotationText(e),
      primary_key: e.primaryKey ?? null,
      fields: serializeFields(e),
      reads: sourceReads(e.structDef, contents),
    }));
    return { sources };
  } finally {
    await cleanup();
  }
}

// Each compile problem is classified on its own. The compiler's own problems are about the
// model or query its author wrote, so they cross the public boundary in full. A few carry
// the warehouse's or the runtime's own text instead: a schema read, the SQL a source sends
// for its schema, an exception the compiler caught. That text can hold credentials or
// describe the warehouse, so such a problem is reduced to its kind, at its place.
const WAREHOUSE_PROBLEMS = new Map([
  ["failed-to-fetch-table-schema", "The warehouse did not return this table's schema."],
  ["failed-to-fetch-sql-source-schema", "The warehouse did not return this SQL source's schema."],
  ["invalid-sql-source", "The warehouse rejected this source's SQL."],
  ["compiler-bug", "The Malloy compiler failed internally."],
]);
const WITHHELD_REASON = "Its reason is withheld here because it can describe the warehouse.";

function diagnosticText(diagnostics) {
  return diagnostics.map(({ message, path, line, column }) =>
    `${path ? `${path}:` : ""}${line ? `${line}:${column ?? 1}: ` : ""}${message}`,
  ).join("\n");
}

export class MalloyQueryCompilationError extends Error {
  constructor(diagnostics) {
    super(diagnosticText(diagnostics));
    this.diagnostics = diagnostics;
  }
}

// A compile the warehouse failed. Its message stays the warehouse's own, for the internal
// path that tells a permission from an outage; `diagnostics` and `publicMessage` say what
// the model's author may read: every problem, the warehouse's reduced to its kind.
export class MalloyWarehouseCompileError extends Error {
  constructor(error, diagnostics) {
    super(error.message, { cause: error });
    this.diagnostics = diagnostics;
    this.publicMessage = diagnosticText(diagnostics);
  }
}

function diagnosticRedactor(secrets) {
  const values = new Set();
  // A secret's text, and when that text is JSON (a key file), each value inside it. A value
  // inside is not read as JSON again: a Dot VPN route holds the broker's payloads as JSON text,
  // whose words (client, tun, 3) are words of any diagnostic. The payloads never reach one.
  const collect = (value, parse) => {
    if (value && typeof value === "object") return Object.values(value).forEach((item) => collect(item, parse));
    if (typeof value !== "string" || !value || values.has(value)) return;
    values.add(value);
    try {
      const parsed = parse ? JSON.parse(value) : undefined;
      if (parsed && typeof parsed === "object") collect(parsed, false);
    } catch { /* Most secrets are plain strings. */ }
    try {
      const url = new URL(value);
      if (url.password) {
        values.add(url.password);
        values.add(decodeURIComponent(url.password));
      }
    } catch { /* Only connection URLs have password components. */ }
  };
  collect(secrets, true);
  const ordered = [...values].sort((a, b) => b.length - a.length);
  return (message) => ordered.reduce((text, value) => text.split(value).join("<redacted>"), message);
}

// Exported for the HTTP-boundary contract tests; only a MalloyError's own problems are
// classified, never free-form exception text or a driver error's code.
export function queryCompilationError(error, files, secrets) {
  const problems = error instanceof malloy.MalloyError
    ? error.problems.filter((problem) => problem.severity === "error")
    : [];
  if (!problems.length) return error;
  const redact = diagnosticRedactor(secrets);
  // The warehouse's problems first: a schema it did not return makes every field read from
  // it look undefined, so they are the cause the rest follow from.
  const warehouse = problems.filter((problem) => WAREHOUSE_PROBLEMS.has(problem.code));
  const ordered = [...warehouse, ...problems.filter((problem) => !WAREHOUSE_PROBLEMS.has(problem.code))];
  const diagnostics = ordered.slice(0, 10).map((problem) => {
    const position = problem.at?.range?.start;
    const at = fileKey(problem.at?.url);
    const path = Object.keys(files ?? {}).find((path) => fileUrl(path).toString() === at);
    const kind = WAREHOUSE_PROBLEMS.get(problem.code);
    return {
      code: problem.code,
      message: kind ? `${kind} ${WITHHELD_REASON}` : redact(problem.message).slice(0, 1000),
      ...(path ? { path: redact(path) } : {}),
      ...(Number.isSafeInteger(position?.line) && position.line >= 0 ? { line: position.line + 1 } : {}),
      ...(Number.isSafeInteger(position?.character) && position.character >= 0 ? { column: position.character + 1 } : {}),
    };
  });
  return warehouse.length
    ? new MalloyWarehouseCompileError(error, diagnostics)
    : new MalloyQueryCompilationError(diagnostics);
}

async function querySQL(runner, files, secrets) {
  try {
    return await runner.getSQL();
  } catch (error) {
    throw queryCompilationError(error, files, secrets);
  }
}

async function compiled(promise, files, secrets) {
  try {
    return await promise;
  } catch (error) {
    throw queryCompilationError(error, files, secrets);
  }
}

// A restricted query names only the model's sources Dot lets its reader read (`sources`). Malloy's
// own resolver decides what it names: the query compiles once against the model with every other
// source and named query left out of its namespace, so no spelling (an escaped backticked name, a
// later name of a `source:` list, a named query, the unfiltered base of a row rule) reaches one.
export class MalloySourceWithheldError extends Error {
  constructor(names) {
    super(`This query reads ${names.length ? names.join(", ") : "a source"}, which Dot does not let it read.`);
    this.withheld = names;
  }
}

const UNDEFINED_REFERENCE = new Set(["source-not-found", "source-or-query-not-found"]);

function withholding(model, allowed) {
  const def = model._modelDef;
  const keep = new Set(allowed);
  const contents = Object.fromEntries(
    Object.entries(def.contents).filter(
      ([name, entry]) => keep.has(name) || !(malloy.isSourceDef(entry) || entry.type === "query"),
    ),
  );
  const exports = def.exports.filter((name) => Object.hasOwn(contents, name));
  return new malloy.Model({ ...def, contents, exports }, [], model.fromSources);
}

async function checkReach(runtime, materializer, query, sources, files, secrets) {
  const model = await compiled(materializer.getModel(), files, secrets);
  const compileAgainst = (against) =>
    malloy.Malloy.compile({
      source: query,
      restrictedMode: true,
      method: "query",
      urlReader: runtime.urlReader,
      connections: runtime.connections,
      model: against,
    });
  let problems;
  try {
    await compileAgainst(withholding(model, sources));
    return;
  } catch (error) {
    if (!(error instanceof malloy.MalloyError)) throw error;
    problems = error.problems;
  }
  const withheld = new Set(Object.keys(model._modelDef.contents).filter((name) => !sources.includes(name)));
  const named = new Set();
  for (const problem of problems) {
    const name = UNDEFINED_REFERENCE.has(problem.code)
      ? /^Reference to undefined object '(.*)'$/s.exec(problem.message ?? "")?.[1]
      : undefined;
    if (name !== undefined && withheld.has(name)) named.add(name);
  }
  // Refused as soon as it names a withheld source: what the whole model would say of the query (a
  // field that source lacks, say) would tell what the source holds.
  if (named.size) throw new MalloySourceWithheldError([...named].sort());
  // A query that does not compile against the whole model either is wrong as written: say so.
  await compiled(compileAgainst(model), files, secrets);
  throw new MalloySourceWithheldError([]);
}

function setsUnsafeTimeZone(root, seen) {
  const stack = [root];
  while (stack.length) {
    const value = stack.pop();
    if (value === null || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);
    if (!Array.isArray(value) && unsafeTimeZone(value)) return true;
    stack.push(...(Array.isArray(value) ? value : Object.values(value)));
  }
  return false;
}

function unsafeTimeZoneError(setter) {
  return new MalloyQueryCompilationError([
    {
      code: "unsafe-time-zone",
      message:
        `${setter} sets a time zone holding a quote, a backslash or a control character, which Malloy ` +
        "would write into the warehouse's SQL as typed. Name the zone plainly, such as 'UTC', " +
        "'America/New_York' or 'UTC+05:30'.",
    },
  ]);
}

// The time zones of the source a query leads with and the query's own, as Malloy will write them.
function checkTimeZones(prepared) {
  const query = prepared._query;
  const ref = query?.structRef;
  const leadName = typeof ref === "string" ? ref : (ref?.as ?? ref?.name);
  const lead = typeof leadName === "string" ? prepared._modelDef?.contents?.[leadName] : undefined;
  const seen = new Set();
  if (malloy.isSourceDef(lead ?? {}) && setsUnsafeTimeZone(lead, seen)) throw unsafeTimeZoneError(`The source ${leadName}`);
  if (setsUnsafeTimeZone(query, seen)) throw unsafeTimeZoneError("This query");
}

const CAST_OPERATORS = new Set([MalloyLexer.DOUBLECOLON, MalloyLexer.TRIPLECOLON, MalloyLexer.AS]);
const QUOTED_TYPES = new Set([MalloyLexer.SQ_STRING, MalloyLexer.DQ_STRING, MalloyLexer.SQL_BEGIN]);
const ANNOTATIONS = new Set([MalloyLexer.ANNOTATION, MalloyLexer.DOC_ANNOTATION]);
const QUIET = { syntaxError() {} };

// A query's tokens, comments included, as the token stream Malloy's own parser reads them: its
// lexer, with the fix Malloy's parser makes for a closing brace too many. What the lexer cannot read
// is left to the compile, which reports it.
function queryTokens(query) {
  const { tokenStream } = makeMalloyParser(query, { lexerErrorListener: QUIET });
  tokenStream.fill();
  return tokenStream.getTokens().filter((token) => token.type !== Token.EOF);
}

// Whether a query casts to a quoted SQL type (`x::"T"`, `x:::'T'`, `cast(x as """T""")`), which
// Malloy writes into the warehouse's SQL as typed: restricted mode checks only its characters, so
// one can carry a subquery that reads any table. Read from Malloy's own tokens, past its comments.
function castsToSQLType(tokens) {
  let afterCast = false;
  for (const token of tokens) {
    if (token.channel !== Token.DEFAULT_CHANNEL || ANNOTATIONS.has(token.type)) continue;
    if (afterCast && QUOTED_TYPES.has(token.type)) return true;
    afterCast = CAST_OPERATORS.has(token.type);
  }
  return false;
}

// Whether a query writes a backquoted name (Malloy's BQ_STRING) holding what could end a quoted SQL
// string (`UNSAFE_NAME`), which one name can turn into a subquery that reads any table. Read from
// Malloy's own tokens, as it will compile them.
function namesUnsafely(tokens) {
  return tokens.some((token) => token.type === MalloyLexer.BQ_STRING && UNSAFE_NAME.test(token.text.slice(1, -1)));
}

// The names a restricted query's compile writes that its text does not show: those of the sources it
// reads, as their model and their tables' schema name them (a column, a record's field, a dimension).
// Each is held to what the query's own names are held to.
function checkFieldNames(prepared) {
  const name = unsafeFieldName(prepared._query, prepared._modelDef?.contents ?? {});
  if (name === null) return;
  throw new MalloyQueryCompilationError([
    {
      code: "unsafe-name",
      message:
        `This query reads a field named ${JSON.stringify(name.slice(0, 80))}, which holds a quote, a backslash, ` +
        "a backquote or a control character that Malloy can write into the warehouse's SQL as typed. Name it in " +
        "the model with letters, digits, spaces and underscores (rename:), or leave it out (except:).",
    },
  ]);
}

// A row rule Dot applies by renaming a source's definition and defining the name again, right after
// it, as the renamed source filtered by the rule (app/malloy_rls.py). Dot finds the definition by its
// text, which a model can hide from it (a comment inside `source:`, an escaped name, a later name of
// a list) while leaving a decoy in a comment, where the wrapper then lands unread. So each governed
// name (`governed`: `{source, path, line}`, the line its wrapper starts on, 0-based) must resolve in
// the compiled model to the definition on that line of the text Dot wrote for that file: the wrapper.
// The file is the one Malloy reads at the definition's location (`fileKey`). Two paths can be one URL
// to Malloy (`a b` and `a%20b`, `a\b` and `a/b`), and the URL map keeps the last one's text, so the
// text there must be the governed file's own.
export class MalloyRowRuleError extends Error {}

async function checkGoverned(model, governed, { files, secrets, urlMap }) {
  if (!Array.isArray(governed) || !governed.length) return;
  const contents = (await compiled(model.getModel(), files, secrets))._modelDef?.contents ?? {};
  for (const { source, path, line } of governed) {
    const entry = Object.hasOwn(contents, source) ? contents[source] : undefined;
    const at = entry?.location;
    const key = typeof path === "string" && Object.hasOwn(files ?? {}, path) ? fileUrl(path).toString() : undefined;
    const read = fileKey(at?.url);
    if (key !== undefined && read === key && urlMap.get(key) !== files[path]) {
      const others = Object.keys(files).filter(
        (other) => other !== path && other !== CONFIG_FILE && fileUrl(other).toString() === key,
      );
      throw new MalloyRowRuleError(
        `Dot could not apply the row rule of ${source}: Malloy reads ${[path, ...others].map((p) => JSON.stringify(p)).join(" and ")} ` +
          "as one file. Rename all but one of them.",
      );
    }
    if (!malloy.isSourceDef(entry ?? {}) || key === undefined || read !== key || at?.range?.start?.line !== line) {
      throw new MalloyRowRuleError(
        `Dot could not apply the row rule of ${source}: the model defines it where Dot did not put the rule. ` +
          `Define it once, as "source: ${source} is ..." at the start of a line, with no comment inside the definition.`,
      );
    }
  }
}

// `restricted` compiles the query in Malloy's restricted mode (loadRestrictedQuery): it rejects
// raw connection.table()/sql(), imports, and new givens, so an untrusted query cannot reach the
// warehouse outside the model's governed sources. Dot sets it on every user query. On top, a
// restricted query is held to the sources Dot names (`sources`, when it sends them), to Malloy's
// own types, to plain names (its own and those of the sources it reads), to real time zones and to
// strings without a backslash where the warehouse's settings decide what one means: the ways
// restricted mode still lets its text reach other tables. A row rule holds only where Malloy
// resolves its source to the filtered definition Dot wrote (`governed`, `checkGoverned`).
async function loadQuery(runtime, entryPath, query, { restricted, sources, files, secrets, governed, urlMap }) {
  const model = runtime.loadModel(fileUrl(entryPath));
  await checkGoverned(model, governed, { files, secrets, urlMap });
  if (!restricted) return model.loadQuery(query);
  const tokens = queryTokens(query);
  if (castsToSQLType(tokens)) {
    throw new MalloyQueryCompilationError([
      {
        code: "sql-type-cast",
        message:
          "This query casts to a quoted SQL type, which Malloy would write into the warehouse's SQL as typed. " +
          "Cast to a Malloy type instead: ::number, ::string, ::date, ::timestamp or ::boolean.",
      },
    ]);
  }
  if (namesUnsafely(tokens)) {
    throw new MalloyQueryCompilationError([
      {
        code: "unsafe-name",
        message:
          "This query has a backquoted name holding a quote, a backslash, a backquote or a control character, " +
          "which Malloy can write into the warehouse's SQL as typed. Name it with letters, digits, spaces and " +
          "underscores instead.",
      },
    ]);
  }
  if (Array.isArray(sources)) await checkReach(runtime, model, query, sources, files, secrets);
  const runner = model.loadRestrictedQuery(query);
  const prepared = await compiled(runner.getPreparedQuery(), files, secrets);
  checkTimeZones(prepared);
  checkFieldNames(prepared);
  strictStrings.add(prepared);
  return runner;
}

function outputFields(resultExplore) {
  if (!resultExplore?.allFields) return [];
  return resultExplore.allFields
    .filter((f) => f.isAtomicField?.())
    .map((f) => ({ name: f.name, type: f.type }));
}

export async function compile({
  files, entryPath = "index.malloy", query, secrets, cacheKey, restricted = false, sources, governed,
}) {
  const { runtime, urlMap, cleanup } = buildRuntime(files, secrets, cacheKey);
  try {
    const runner = await loadQuery(runtime, entryPath, query, { restricted, sources, files, secrets, governed, urlMap });
    const sql = await querySQL(runner, files, secrets);
    let fields = [];
    try {
      const preparedResult = await runner.getPreparedResult();
      fields = outputFields(preparedResult?.resultExplore);
    } catch {
      // Optional metadata; compile still succeeds
    }
    return { sql, fields };
  } finally {
    await cleanup();
  }
}

export async function run({
  files, entryPath = "index.malloy", query, secrets, cacheKey, rowLimit, restricted = false, labels, sources, governed,
}) {
  const { runtime, urlMap, cleanup } = buildRuntime(files, secrets, cacheKey, labels);
  try {
    const runner = await loadQuery(runtime, entryPath, query, { restricted, sources, files, secrets, governed, urlMap });
    const sql = await querySQL(runner, files, secrets);
    const result = await runner.run({ rowLimit: rowLimit ?? DEFAULT_ROW_LIMIT });
    const fields = outputFields(result?.resultExplore);
    const rows = result.data.toJSON();
    return { sql, fields, rows, rowCount: rows.length };
  } finally {
    await cleanup();
  }
}
