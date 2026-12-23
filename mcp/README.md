# Helm tools for agents

An MCP server that lets any agent put a card on the glasses, ask the wearer a question and get the answer.

| Tool | Does |
|---|---|
| `show_card` | Shows information. No reply. At most 4 lines of 13 characters |
| `ask_user` | Asks a question with 2 or 3 options and waits for the answer (45 seconds unless `wait_s` says otherwise) |
| `check_answer` | Looks up an earlier question by its id |
| `glasses_status` | Battery, last seen, open questions |

If nobody has answered, `ask_user` says so and returns an id. It never picks an answer. The question stays open, even if the agent cancels the call. To retry or keep waiting, call it again with the same `idempotency_key`; the wearer is not asked twice.

## Run it

Needs Node 24. Run `npm install` in this folder once. There is no build step.

| Variable | Meaning |
|---|---|
| `HELM_API_URL` | The Helm server, such as `https://your-server.example` |
| `HELM_API_TOKEN` | The server's `API_TOKEN` |

### Claude Code

```
claude mcp add helm -e HELM_API_URL=https://your-server.example -e HELM_API_TOKEN=your-token -- node C:/path/to/helm/mcp/src/stdio.ts
```

Or, once the Helm server serves `/mcp`, with nothing to install:

```
claude mcp add --transport http helm https://your-server.example/mcp --header "Authorization: Bearer your-token"
```

### Any other MCP client

```json
{
  "mcpServers": {
    "helm": {
      "command": "node",
      "args": ["C:/path/to/helm/mcp/src/stdio.ts"],
      "env": { "HELM_API_URL": "https://your-server.example", "HELM_API_TOKEN": "your-token" }
    }
  }
}
```

Clients that support Streamable HTTP can use the `/mcp` URL with the header `Authorization: Bearer your-token`. Keep the token out of files you share.

## Mount it in a server

```ts
import { createHelmClient } from "../mcp/src/client.ts";
import { createMcpHttpHandler } from "../mcp/src/http.ts";

const mcp = createMcpHttpHandler({
  client: createHelmClient({ baseUrl, token: apiToken }), // where this server answers /v1
  apiToken,
  allowedOrigins, // browser origins; other origins get 403
});
app.all("/mcp", (c) => mcp(c.req.raw));
```

## Check it

`npm test` and `npm run typecheck`.
