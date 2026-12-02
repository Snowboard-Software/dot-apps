import { getConnectionProperties, registerConnectionType } from "@malloydata/malloy";
import { PostgresConnection } from "@malloydata/db-postgres";

// Upstream's postgres type with one change: each pg client hears its own 'error' event. pg also
// emits a dropped connection (a terminated backend, a failover, a reset) that way. The query it
// ends rejects with it anyway, and an event nobody hears would end this process, which serves
// every organisation.
export class ListenedPostgresConnection extends PostgresConnection {
  async getClient() {
    const client = await super.getClient();
    client.on("error", () => {});
    return client;
  }
}

registerConnectionType("postgres", {
  displayName: "PostgreSQL",
  factory: async (config) => new ListenedPostgresConnection(config),
  properties: getConnectionProperties("postgres"),
});
