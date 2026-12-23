// npm run mock: the stand-in server on http://localhost:8787, token "dev-token".
// PORT and EMPTY=1 (no example data) can be set. Listens on this computer only.
import { createServer } from "node:http";
import { MockServer } from "./api.ts";

const port = Number(process.env.PORT ?? 8787);
const mock = new MockServer({ token: "dev-token", empty: process.env.EMPTY === "1" });

createServer(async (req, res) => {
  const origin = req.headers.origin ?? "";
  if (/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE");
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") return void res.writeHead(204).end();
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const hasBody = req.method === "POST" || req.method === "PUT";
  const answer = await mock.fetch(`http://localhost:${port}${req.url}`, {
    method: req.method,
    headers: { Authorization: req.headers.authorization ?? "", "Content-Type": "application/json" },
    body: hasBody ? Buffer.concat(chunks) : undefined,
  });
  res.writeHead(answer.status, { "Content-Type": "application/json" });
  res.end(await answer.text());
}).listen(port, "127.0.0.1", () => console.log(`Mock server on http://localhost:${port}, token "dev-token"`));
