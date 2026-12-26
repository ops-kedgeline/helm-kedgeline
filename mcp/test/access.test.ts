// Who may use the HTTP endpoint, and how both entry points start and stop.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createHelmClient } from "../src/client.ts";
import { TOKEN, startFakeApi, type FakeApi } from "./fake-api.ts";
import { ORIGIN, STDIO, connectHttp, connectStdio, startHttp, until } from "./helpers.ts";

let api: FakeApi;
let http: Awaited<ReturnType<typeof startHttp>>;
before(async () => {
  api = await startFakeApi();
  http = await startHttp(api.url);
});
after(async () => {
  await http.stop();
  await api.stop();
});

const call = (name: string, args: object = {}) => ({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
const post = (body: object, headers: Record<string, string> = {}, init: RequestInit = {}) =>
  fetch(http.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${TOKEN}`, ...headers },
    body: JSON.stringify(body),
    ...init,
  });

test("a missing or wrong token gets 401 and never reaches the API", async () => {
  const before = api.requests.length;
  for (const authorization of ["", "Bearer", "Bearer wrong", `Basic ${TOKEN}`, `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(0, -1)}`]) {
    const response = await post(call("glasses_status"), { authorization });
    assert.equal(response.status, 401, authorization);
    assert.equal(response.headers.get("www-authenticate"), "Bearer");
    assert.ok(!(await response.text()).includes(TOKEN));
  }
  await assert.rejects(connectHttp(http.url, "wrong"));
  assert.equal(api.requests.length, before);
});

test("an unknown Origin gets 403, even with the token", async () => {
  for (const origin of ["https://evil.example", "null", `${ORIGIN}.evil.example`]) {
    assert.equal((await post(call("glasses_status"), { origin })).status, 403, origin);
  }
  const allowed = await post(call("glasses_status"), { origin: ORIGIN });
  assert.equal(allowed.status, 200);
  assert.match(await allowed.text(), /81%/);
});

test("only POST is served", async () => {
  for (const method of ["GET", "DELETE"]) {
    const response = await fetch(http.url, { method, headers: { authorization: `Bearer ${TOKEN}`, accept: "text/event-stream" } });
    assert.equal(response.status, 405);
  }
});

test("one client's cancel does not stop another client's question", async () => {
  const question = call("ask_user", { question: "Go?", options: ["Yes", "No"], wait_s: 5 });
  const pending = post(question, { "mcp-session-id": "a" });
  await until(() => api.polling === 1);
  const cancel = { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } };
  assert.equal((await post(cancel, { "mcp-session-id": "b" })).status, 202);
  assert.equal((await post(cancel)).status, 202);
  assert.equal(api.polling, 1);
  api.close(api.last().id, { status: "answered", answer: 0 });
  assert.match(await (await pending).text(), /The wearer chose/);
});

test("a dropped HTTP connection stops the polling", async () => {
  const abort = new AbortController();
  const response = await post(call("ask_user", { question: "Go?", options: ["Yes", "No"], wait_s: 60 }), {}, { signal: abort.signal });
  await until(() => api.polling === 1);
  abort.abort();
  await assert.rejects(response.text());
  await until(() => api.polling === 0);
});

test("an API token the server refuses becomes a tool error without the token", async () => {
  const client = await connectStdio(api.url, "stale-token");
  try {
    const result = await client.callTool({ name: "glasses_status", arguments: {} });
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /refused the API token/);
    assert.ok(!JSON.stringify(result).includes("stale-token"));
  } finally {
    await client.close();
  }
});

test("an unreachable or wrong server is explained", async () => {
  const gone = await startFakeApi();
  await gone.stop();
  await assert.rejects(createHelmClient({ baseUrl: gone.url, token: TOKEN }).getStatus(), /Could not reach the Helm server/);
  await assert.rejects(createHelmClient({ baseUrl: `${api.url}/v1/cards/x`, token: TOKEN }).getStatus(), /No such card/);
  assert.throws(() => createHelmClient({ baseUrl: api.url, token: "bad\ntoken" }), (error: Error) => !error.message.includes("bad"));
  for (const baseUrl of ["helm.example", "ftp://helm.example", "https://"]) {
    assert.throws(() => createHelmClient({ baseUrl, token: TOKEN }), /must start with http/);
  }
  const page = createServer((_, res) => res.end("<html>Welcome</html>")).listen(0, "127.0.0.1");
  await once(page, "listening");
  const baseUrl = `http://127.0.0.1:${(page.address() as AddressInfo).port}`;
  await assert.rejects(createHelmClient({ baseUrl, token: TOKEN }).getStatus(), /unexpected reply \(HTTP 200\)/);
  page.closeAllConnections();
  page.close();
});

async function runStdio(env: Record<string, string>) {
  const child = spawn(process.execPath, [STDIO], { env, stdio: ["pipe", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  child.stdin.end();
  const [code] = await once(child, "close");
  return { code, stdout, stderr };
}

test("stdio logs only to stderr, and exits when its input ends or its settings are missing", async () => {
  const ok = await runStdio({ HELM_API_URL: api.url, HELM_API_TOKEN: TOKEN });
  assert.equal(ok.code, 0);
  assert.equal(ok.stdout, "");
  assert.match(ok.stderr, /ready/);
  assert.ok(!ok.stderr.includes(TOKEN));

  const missing = await runStdio({});
  assert.equal(missing.code, 1);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /Set HELM_API_URL and HELM_API_TOKEN/);
});

test("agents are turned away while they are switched off, but only learn why with the token", async () => {
  let on = false;
  const other = await startHttp(api.url, async () => on);
  try {
    const ask = (token: string) =>
      fetch(other.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
        body: JSON.stringify(call("glasses_status")),
      });
    const before = api.requests.length;
    const off = await ask(TOKEN);
    assert.equal(off.status, 403);
    assert.match(await off.text(), /Agents are switched off in Helm/);
    assert.equal((await ask("wrong")).status, 401);
    assert.equal(api.requests.length, before);
    on = true;
    const again = await ask(TOKEN);
    assert.equal(again.status, 200);
    await again.text();
  } finally {
    await other.stop();
  }
});
