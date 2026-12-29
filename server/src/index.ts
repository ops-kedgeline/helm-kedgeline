import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createHelmClient } from "../../mcp/src/client.ts";
import { createMcpHttpHandler } from "../../mcp/src/http.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { offWhenUnused } from "./idle.ts";
import { writeLog } from "./log.ts";
import { readFeatures } from "./turns.ts";

try {
  const config = loadConfig(process.env);
  const db = await openDatabase(
    config.databaseUrl ? { url: config.databaseUrl } : { dir: process.env.HELM_DATA_DIR || join(import.meta.dirname, "..", ".data") },
  );
  const minutes = config.idleOffMinutes;
  const idle = minutes
    ? offWhenUnused(minutes, () => {
        console.log(`Turning off: the web app was not used for ${minutes} minutes`);
        void stop(`not used for ${minutes} minutes`); // ends with code 0, which Fly.io does not restart
      })
    : undefined;
  const app = createApp({ db, config, clock: () => new Date(), idle });

  // The agent tools use the same HTTP API as everyone else. The handler checks the token itself.
  const client = createHelmClient({ baseUrl: `http://127.0.0.1:${config.port}`, token: config.apiToken });
  const mcp = createMcpHttpHandler({ client, apiToken: config.apiToken, isOn: async () => (await readFeatures(db)).agents });
  app.all("/mcp", (c) => mcp(c.req.raw));

  const server = serve(
    { fetch: app.fetch, port: config.port, hostname: config.dev ? "127.0.0.1" : undefined },
    ({ port }) => console.log(`Helm server on port ${port}${config.dev ? ", with development tokens" : ""}`),
  );

  let stopping = false;
  const stop = async (why?: string) => {
    if (stopping) return;
    stopping = true;
    // A database that does not answer must not keep the server on.
    const written = writeLog(db, new Date(), { what: "off", note: why }).catch(() => {});
    await Promise.race([written, new Promise((resolve) => setTimeout(resolve, 2_000))]);
    server.close(() => db.close().then(() => process.exit(0)));
    if ("closeAllConnections" in server) server.closeAllConnections(); // ends long polls
  };
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
  await writeLog(db, new Date(), { what: "on" });
} catch (error) {
  console.error("Could not start:", error instanceof Error ? error.message : error);
  process.exit(1);
}
