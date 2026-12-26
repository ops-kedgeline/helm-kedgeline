import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createHelmClient } from "../src/client.ts";
import { createMcpHttpHandler } from "../src/http.ts";
import { TOKEN } from "./fake-api.ts";

export const STDIO = fileURLToPath(new URL("../src/stdio.ts", import.meta.url));
export const ORIGIN = "https://helm.example";

export async function until(condition: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Waited 5 seconds for a condition that did not come true.");
    await sleep(10);
  }
}

export async function connectStdio(url: string, token: string): Promise<Client> {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [STDIO], env: { HELM_API_URL: url, HELM_API_TOKEN: token }, stderr: "ignore" }));
  return client;
}

export async function connectHttp(url: string, token: string): Promise<Client> {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}

/** Serve the handler the way the real server will, with Hono's Node adapter. */
export async function startHttp(apiUrl: string, isOn?: () => Promise<boolean>) {
  const handler = createMcpHttpHandler({
    client: createHelmClient({ baseUrl: apiUrl, token: TOKEN }),
    apiToken: TOKEN,
    isOn,
    allowedOrigins: [ORIGIN],
  });
  const server = serve({ fetch: handler, port: 0, hostname: "127.0.0.1" });
  if (!server.listening) await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    async stop() {
      if ("closeAllConnections" in server) server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}
