// MCP over stateless Streamable HTTP, as one web-standard handler to mount at /mcp.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CancelledNotificationSchema, isInitializeRequest, isJSONRPCRequest } from "@modelcontextprotocol/sdk/types.js";
import type { HelmClient } from "./client.ts";
import { createHelmMcpServer } from "./server.ts";

export interface McpHttpOptions {
  client: HelmClient;
  /** The bearer token callers must send. */
  apiToken: string;
  /** Asked at every request with a valid token. Default: always on. */
  isOn?: () => Promise<boolean>;
  /** Browser origins that may call this. Requests without an Origin header are not affected. Default: none. */
  allowedOrigins?: string[];
}

export function createMcpHttpHandler(options: McpHttpOptions): (request: Request) => Promise<Response> {
  const { client, apiToken, isOn, allowedOrigins = [] } = options;
  if (!apiToken) throw new Error("createMcpHttpHandler needs an API token.");
  const expected = sha256(apiToken);

  // Calls that are still running, so that a cancel, which arrives as a separate
  // request, can find them. Each client gets a random session id only for this:
  // request ids repeat between clients. Nothing else depends on it, so any
  // instance can serve any request, and a cancel that reaches another instance
  // just means the wait runs to its limit.
  const running = new Map<string, () => void>();

  return async (request) => {
    const origin = request.headers.get("origin");
    if (origin !== null && !allowedOrigins.includes(origin)) return refuse(403, "This origin is not allowed.");

    const token = /^Bearer +(\S+) *$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    // Hashing first gives both sides the same length, which timingSafeEqual needs.
    if (!timingSafeEqual(sha256(token), expected)) return refuse(401, "A valid API token is required.", { "www-authenticate": "Bearer" });

    if (isOn && !(await isOn())) return refuse(403, "Agents are switched off in Helm. The wearer can switch them on in the web app, under Event manager.");

    // No server-to-client stream (GET) and no session to end (DELETE).
    if (request.method !== "POST") return refuse(405, "Use POST.", { allow: "POST" });

    const session = request.headers.get("mcp-session-id");
    const keys: string[] = [];
    let newSession = false;

    const server = createHelmMcpServer(client);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const finish = () => {
      for (const key of keys) running.delete(key);
      void server.close(); // also stops any tool that is still waiting
    };
    transport.onmessage = (message) => {
      if (isInitializeRequest(message)) newSession = true;
      if (session === null) return;
      const cancelled = CancelledNotificationSchema.safeParse(message);
      if (cancelled.success) running.get(JSON.stringify([session, cancelled.data.params.requestId]))?.();
      if (isJSONRPCRequest(message)) {
        const key = JSON.stringify([session, message.id]);
        keys.push(key);
        running.set(key, finish);
      }
    };
    await server.connect(transport);

    const response = await transport.handleRequest(request);
    if (newSession) response.headers.set("mcp-session-id", randomUUID());
    if (!response.body) {
      finish();
      return response;
    }
    // Clean up when the reply has been sent, or when the caller disconnects.
    const body = response.body.pipeThrough(new TransformStream({ flush: finish, cancel: finish }));
    return new Response(body, response);
  };
}

function sha256(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

function refuse(status: number, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }, { status, headers });
}
