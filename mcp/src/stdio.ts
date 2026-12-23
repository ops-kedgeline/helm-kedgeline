// Run as a local MCP server: HELM_API_URL=... HELM_API_TOKEN=... node src/stdio.ts
// stdout carries the protocol, so everything else goes to stderr.
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createHelmClient } from "./client.ts";
import { createHelmMcpServer } from "./server.ts";

const { HELM_API_URL, HELM_API_TOKEN } = process.env;

try {
  if (!HELM_API_URL || !HELM_API_TOKEN) throw new Error("Set HELM_API_URL and HELM_API_TOKEN.");
  const server = createHelmMcpServer(createHelmClient({ baseUrl: HELM_API_URL, token: HELM_API_TOKEN }));
  server.server.onerror = (error) => console.error(`helm-mcp: ${error.message}`);
  process.stdin.on("end", () => void server.close()); // the client is gone, so stop waiting for answers
  await server.connect(new StdioServerTransport());
  console.error("helm-mcp: ready");
} catch (error) {
  console.error(`helm-mcp: ${(error as Error).message}`);
  process.exitCode = 1;
}
