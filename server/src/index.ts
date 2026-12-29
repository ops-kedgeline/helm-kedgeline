import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createHelmClient } from "../../mcp/src/client.ts";
import { createMcpHttpHandler } from "../../mcp/src/http.ts";
import { createApp } from "./app.ts";
import { Backup, postgres, restore } from "./backup.ts";
import { loadConfig } from "./config.ts";
import { openDatabase } from "./db.ts";
import { offWhenUnused } from "./idle.ts";
import { writeLog } from "./log.ts";
import { readFeatures } from "./turns.ts";

const messageOf = (error: unknown) => (error instanceof Error ? error.message : error);

try {
  const config = loadConfig(process.env);
  const file = join(process.env.HELM_DATA_DIR || join(import.meta.dirname, "..", ".data"), "helm.db");
  const vault = config.backupUrl ? postgres(config.backupUrl) : undefined;
  if (vault && (await restore(vault, file))) console.log("There was no database here, so the newest backup was brought back");
  const db = openDatabase(file);
  const backup = vault && new Backup(db, vault);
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
    await writeLog(db, new Date(), { what: "off", note: why }).catch(() => {});
    // What is new since the last copy goes into the backup too, but one that can't be reached must not keep the server on.
    const copied = backup?.copy().catch((error) => console.error("The last backup failed:", messageOf(error)));
    await Promise.race([copied, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    server.close(() => db.close().then(() => process.exit(0)));
    if ("closeAllConnections" in server) server.closeAllConnections(); // ends long polls
  };
  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
  await writeLog(db, new Date(), { what: "on" });
  backup?.repeat((error) => {
    console.error("The backup failed:", messageOf(error));
    void writeLog(db, new Date(), { what: "backup" }).catch(() => {});
  });
} catch (error) {
  console.error("Could not start:", messageOf(error));
  process.exit(1);
}
