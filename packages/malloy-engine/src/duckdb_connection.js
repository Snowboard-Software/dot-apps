import { DuckDBConnection } from "@malloydata/db-duckdb";
import "@malloydata/db-duckdb/native";
import { getConnectionProperties, registerConnectionType } from "@malloydata/malloy";

// Upstream shares native instances across connections, but records a new
// connection only after await instance.connect(). A concurrent close can destroy
// that instance during the await and segfault the process. Guard instance
// acquisition and release together; query execution remains concurrent.
let lifecycle = Promise.resolve();
function withLifecycle(operation) {
  const result = lifecycle.then(operation);
  lifecycle = result.then(() => undefined, () => undefined);
  return result;
}

class ManagedDuckDBConnection extends DuckDBConnection {
  async setup() {
    // Also guard the lazy reopen after idle(), which uses the same native pool.
    return withLifecycle(() => super.setup());
  }

  async close() {
    return withLifecycle(() => super.close());
  }

  async idle() {
    return withLifecycle(() => super.idle());
  }
}

// Every DuckDB option acts on this host, so only these reach the driver. Which file
// databasePath may name is the caller's decision (app/duckdb_security.py): the engine knows no org.
const PASSED_OPTIONS = ["name", "databasePath", "workingDirectory", "threads", "memoryLimit"];

export function confinedDuckDBOptions(config) {
  const allowLocal = process.env.MALLOY_DUCKDB_ALLOW_LOCAL_FILES === "1";
  const options = { readOnly: true, enableExternalAccess: allowLocal };
  for (const key of PASSED_OPTIONS) {
    if (config[key] !== undefined) options[key] = config[key];
  }
  return options;
}

registerConnectionType("duckdb", {
  displayName: "DuckDB",
  properties: getConnectionProperties("duckdb"),
  factory: (config) => withLifecycle(async () => {
    const connection = new ManagedDuckDBConnection(confinedDuckDBOptions(config));
    await connection.connecting;
    return connection;
  }),
});
