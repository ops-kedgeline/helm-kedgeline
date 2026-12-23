import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createHelmClient } from "../../mcp/src/client.ts";
import { createMcpHttpHandler } from "../../mcp/src/http.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";

try {
  const config = loadConfig(process.env);
  const db = await openDatabase(
    config.databaseUrl ? { url: config.databaseUrl } : { dir: process.env.HELM_DATA_DIR || join(import.meta.dirname, "..", ".data") },
  );
  const app = createApp({ db, config, clock: () => new Date() });

  // The agent tools use the same HTTP API as everyone else. The handler checks the token itself.
  const client = createHelmClient({ baseUrl: `http://127.0.0.1:${config.port}`, token: config.apiToken });
  const mcp = createMcpHttpHandler({ client, apiToken: config.apiToken });
  app.all("/mcp", (c) => mcp(c.req.raw));

  const server = serve(
    { fetch: app.fetch, port: config.port, hostname: config.dev ? "127.0.0.1" : undefined },
    ({ port }) => console.log(`Helm server on port ${port}${config.dev ? ", with development tokens" : ""}`),
  );

  const stop = () => {
    server.close(() => db.close().then(() => process.exit(0)));
    if ("closeAllConnections" in server) server.closeAllConnections(); // ends long polls
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch (error) {
  console.error("Could not start:", error instanceof Error ? error.message : error);
  process.exit(1);
}
