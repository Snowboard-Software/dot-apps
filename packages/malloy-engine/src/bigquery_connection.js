import { BigQuery } from "@google-cloud/bigquery";
import { BigQueryConnection } from "@malloydata/db-bigquery";
import { getConnectionProperties, Malloy, registerConnectionType } from "@malloydata/malloy";
import { OAuth2Client } from "google-auth-library";

// Dot decides who a query runs as and hands the engine that person's BigQuery access token
// (domain-wide delegation, minted in Python). Upstream accepts only service-account keys, so
// this subclass keeps the service-account client for schema reads and puts every
// row-returning path (jobs, streams, temporary tables, dry runs) on the person's token.
export class DotBigQueryConnection extends BigQueryConnection {
  constructor(config) {
    const { accessToken, labels, ...upstream } = config;
    super(upstream);
    this.schemaClient = this.bigQuery;
    this.jobLabels = labels && typeof labels === "object" && Object.keys(labels).length ? labels : undefined;
    if (accessToken) {
      const authClient = new OAuth2Client();
      authClient.setCredentials({ access_token: accessToken });
      // A token knows no project, so jobs bill where native Dot runs them: quota project, else data project.
      const projectId = upstream.billingProjectId || upstream.projectId || upstream.serviceAccountKey?.project_id;
      this.bigQuery = new BigQuery({ userAgent: `Malloy/${Malloy.version}`, authClient, projectId });
    }
  }

  // Schemas come from the service account: every person shares one compiled model per model
  // version, and a person who cannot read one table still compiles the rest. No rows are read.
  #schemaView() {
    return Object.create(this, { bigQuery: { value: this.schemaClient } });
  }

  getTableFieldSchema(tablePath) {
    return super.getTableFieldSchema.call(this.#schemaView(), tablePath);
  }

  getSQLBlockSchema(sqlRef) {
    return super.getSQLBlockSchema.call(this.#schemaView(), sqlRef);
  }

  // Upstream reads a `dataset.table` path's schema from projectId but writes the path into the SQL
  // as given, where BigQuery reads it in the project the job runs in: the billing project, when one
  // is set. Naming projectId in the path makes both the same table, so a model that leaves its
  // project to the connection reads that project, dev or production (ENG-2137).
  fetchTableSchema(tableName, tablePath) {
    return super.fetchTableSchema(tableName, this.#inProject(tablePath));
  }

  #inProject(tablePath) {
    const project = this.config.projectId;
    const segments = this.decodeTablePathSegments(tablePath);
    if (typeof project !== "string" || !project || segments.length !== 2 || segments.some((s) => s.includes("`"))) {
      return tablePath;
    }
    return `\`${[project, ...segments].join(".")}\``;
  }

  createBigQueryJob(options) {
    return super.createBigQueryJob({
      // Dot's native BigQuery SQL runs uncapped, so Malloy does too instead of upstream's silent
      // 25 GiB default. A Git-connected config that sets maximumBytesBilled keeps its cap.
      maximumBytesBilled: this.config.maximumBytesBilled || undefined,
      ...(this.jobLabels ? { labels: this.jobLabels } : {}),
      ...options,
    });
  }
}

registerConnectionType("bigquery", {
  displayName: "BigQuery",
  properties: [
    ...getConnectionProperties("bigquery"),
    { name: "accessToken", displayName: "Access Token", type: "secret", optional: true },
    { name: "labels", displayName: "Job Labels", type: "json", optional: true },
  ],
  factory: async (config) => new DotBigQueryConnection(config),
});
