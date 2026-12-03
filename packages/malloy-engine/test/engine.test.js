import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

process.env.MALLOY_DUCKDB_ALLOW_LOCAL_FILES = "1";

const { compile, run } = await import("../src/engine.js");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const examplesMalloyDir = path.join(repoRoot, "examples", "malloy");

const salesMalloy = fs.readFileSync(path.join(examplesMalloyDir, "sales.malloy"), "utf8");
const malloyConfig = JSON.stringify({
  connections: {
    duckdb: {
      is: "duckdb",
      workingDirectory: examplesMalloyDir,
    },
  },
});
const files = {
  "malloy-config.json": malloyConfig,
  "sales.malloy": salesMalloy,
};

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
    srv.on("error", reject);
  });
}

describe("malloy-engine core", () => {
  it("compile() returns SQL and field metadata for sales.malloy", async () => {
    const res = await compile({
      files,
      entryPath: "sales.malloy",
      query: "run: orders -> { group_by: region; aggregate: total_revenue, order_count }",
      cacheKey: "test-sales-v1",
    });
    assert.ok(res.sql && res.sql.includes("SELECT"), "expected SQL output");
    assert.ok(Array.isArray(res.fields) && res.fields.length === 3, `expected 3 fields, got ${JSON.stringify(res.fields)}`);
    const byName = Object.fromEntries(res.fields.map((f) => [f.name, f.type]));
    assert.equal(byName.region, "string");
    assert.equal(byName.total_revenue, "number");
    assert.equal(byName.order_count, "number");
  });

  it("run() returns rows + field types and reuses cacheKey", async () => {
    const payload = {
      files,
      entryPath: "sales.malloy",
      query: "run: orders -> { group_by: region; aggregate: total_revenue, total_deals; order_by: total_revenue desc }",
      cacheKey: "test-sales-v1",
      rowLimit: 50,
    };
    const first = await run(payload);
    assert.ok(Array.isArray(first.rows) && first.rows.length > 0, "expected rows");
    assert.ok(Array.isArray(first.fields) && first.fields.some((f) => f.name === "total_deals" && f.type === "number"));
    assert.equal(first.rowCount, first.rows.length);

    // Second run with same cacheKey should succeed cleanly and return identical data
    const second = await run(payload);
    assert.deepEqual(second.rows, first.rows);
  });

  it("HTTP server enforces X-Engine-Token while keeping /health public", async () => {
    const port = await findFreePort();
    const token = "test-secret-token-12345";
    const child = spawn(process.execPath, [path.join(__dirname, "../src/server.js")], {
      env: {
        ...process.env,
        MALLOY_ENGINE_HOST: "127.0.0.1",
        MALLOY_ENGINE_PORT: String(port),
        MALLOY_ENGINE_TOKEN: token,
        MALLOY_DUCKDB_ALLOW_LOCAL_FILES: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.stdout?.resume();

    try {
      const base = `http://127.0.0.1:${port}`;
      let ready = false;
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        if (child.exitCode !== null) {
          break;
        }
        try {
          const r = await fetch(`${base}/health`);
          if (r.ok) {
            ready = true;
            break;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(
        ready,
        `malloy-engine server failed to become healthy within 15s (exitCode=${child.exitCode})${stderr ? `: ${stderr.trim()}` : ""}`
      );

      const reqBody = JSON.stringify({
        files,
        entryPath: "sales.malloy",
        query: "run: orders -> { aggregate: order_count }",
      });

      // Missing token -> 401
      const unauth = await fetch(`${base}/compile`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: reqBody,
      });
      assert.equal(unauth.status, 401);

      // Valid token -> 200 ok:true
      const auth = await fetch(`${base}/compile`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-engine-token": token },
        body: reqBody,
      });
      assert.equal(auth.status, 200);
      const body = await auth.json();
      assert.equal(body.ok, true, body.error);
      assert.ok(Array.isArray(body.fields) && body.fields[0].name === "order_count");
    } finally {
      child.kill("SIGTERM");
    }
  });
});
