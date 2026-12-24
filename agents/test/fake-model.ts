// A model that follows a script, behind the same HTTP format as the real ones.
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { connect, type Message, type Model } from "../src/model.ts";

/** Tool calls for one turn, or the final words. A function sees the messages so far. */
export type Turn = [tool: string, input: object][] | string | ((messages: Message[]) => [string, object][] | string);

export async function fakeModel(script: Turn[], faults: number[] = []) {
  const requests: any[] = [];
  let turn = 0;
  const server = createServer(async (req, res) => {
    if (req.method !== "POST") return void res.writeHead(404).end(); // not from a model client
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const fault = faults.shift();
    if (fault === 0) return void res.destroy();
    if (fault) return void res.writeHead(fault).end(`problem with ${req.headers.authorization}`);
    const body = JSON.parse(raw);
    requests.push({ path: req.url, ...body });
    const step = script[turn++] ?? "Done.";
    const now = typeof step === "function" ? step(body.messages) : step;
    const message =
      typeof now === "string"
        ? { role: "assistant", content: now }
        : { role: "assistant", content: null, reasoning_content: "hm", tool_calls: now.map(([name, input], n) => ({ id: `call-${turn}-${n}`, type: "function", function: { name, arguments: JSON.stringify(input) } })) };
    const usage = { prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 400 };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ choices: [{ message }], usage }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  const model: Model = connect({ name: "script", url, key: "secret-key", model: "script-1", price: { input: 1, cached: 0.1, output: 10 } }, 1);
  return { url, model, requests, stop: () => (server.closeAllConnections(), server.close()) };
}
