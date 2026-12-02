// HTTP wrapper around the Malloy engine. Stateless per request: engine.js builds the
// warehouse connection for each request from its own config and secrets (only compiled
// models are cached). Errors (incl. Malloy compile errors) return HTTP 200 with
// {ok:false,error} so the Python connector can feed them into Dot's self-heal loop
// instead of treating them as transport failures.

import express from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  introspect,
  compile,
  run,
  MalloyQueryCompilationError,
  MalloyRowRuleError,
  MalloySourceWithheldError,
  MalloyWarehouseCompileError,
} from "./engine.js";

const PORT = Number(process.env.MALLOY_ENGINE_PORT ?? 4040);

// BigInt is not JSON-serializable; Malloy can return bigint columns as JS BigInt.
// Keep values exact: in-safe-range bigints become Number (so downstream sees a number),
// out-of-range ones become a string so 64-bit IDs/counts above 2^53 aren't silently rounded.
function jsonSafe(obj) {
  return JSON.stringify(obj, (_k, v) => {
    if (typeof v !== "bigint") return v;
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  });
}

function send(res, status, payload) {
  res.status(status).type("application/json").send(jsonSafe(payload));
}

function handler(fn) {
  return async (req, res) => {
    try {
      const result = await fn(req.body ?? {});
      send(res, 200, { ok: true, ...result });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      send(res, 200, {
        ok: false,
        error: message,
        ...(err instanceof MalloyQueryCompilationError
          ? { error_type: "malloy_query_compilation", diagnostics: err.diagnostics }
          : {}),
        // The query names a source of the model Dot did not let it read (`sources`).
        ...(err instanceof MalloySourceWithheldError ? { error_type: "malloy_source_withheld", withheld: err.withheld } : {}),
        // A governed source does not resolve to the filtered definition Dot wrote (`governed`).
        ...(err instanceof MalloyRowRuleError ? { error_type: "malloy_row_rule" } : {}),
        // The warehouse failed the compile: `error` stays its own text, and what the
        // model's author may read travels beside it.
        ...(err instanceof MalloyWarehouseCompileError
          ? { diagnostics: err.diagnostics, public_error: err.publicMessage }
          : {}),
      });
    }
  };
}

// The engine is a shared, privileged process (unsandboxed, whole data/ tree visible, app uid),
// so whoever can POST to it can compile and run models against anything it can read. On
// loopback it may run without a token. Beyond loopback it refuses to start without one, and
// every route except /health requires it in X-Engine-Token.
const TOKEN = (process.env.MALLOY_ENGINE_TOKEN ?? "").trim();
const HOST = process.env.MALLOY_ENGINE_HOST ?? "127.0.0.1";
const LOOPBACK = HOST === "127.0.0.1" || HOST === "localhost" || HOST === "::1";
if (!TOKEN && !LOOPBACK) {
  console.error(
    `refusing to bind ${HOST}:${PORT} without MALLOY_ENGINE_TOKEN: the engine is a shared privileged process, ` +
      `and only an authenticated caller may drive it. Set MALLOY_ENGINE_TOKEN (shared with the app) or bind loopback.`,
  );
  process.exit(1);
}
// Equal-length digests make the comparison constant-time for any input.
const digest = (value) => createHash("sha256").update(value).digest();
const TOKEN_DIGEST = digest(TOKEN);
const tokenMatches = (provided) => typeof provided === "string" && timingSafeEqual(digest(provided), TOKEN_DIGEST);

const app = express();
// Registered before the body parser and the routes, so an unauthenticated caller
// gets neither a parsed 16 MB body nor a handler.
app.use((req, res, next) => {
  if (TOKEN && req.path !== "/health" && !tokenMatches(req.get("x-engine-token"))) {
    send(res, 401, { ok: false, error: "unauthorized: missing or invalid X-Engine-Token" });
    return;
  }
  next();
});
app.use(express.json({ limit: "16mb" }));

app.get("/health", (_req, res) => send(res, 200, { ok: true, service: "malloy-engine" }));
app.post("/introspect", handler(introspect));
app.post("/compile", handler(compile));
app.post("/run", handler(run));

// Default loopback (single-container deployments); blue-green sets MALLOY_ENGINE_HOST=0.0.0.0
// so its chat-lane replica containers can reach the main container's engine (like kaleido).
app.listen(PORT, HOST, () => console.log(`malloy-engine listening on ${HOST}:${PORT} (auth: ${TOKEN ? "token" : "loopback-only"})`));
