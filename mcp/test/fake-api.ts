// A small stand-in for the Helm server.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { CARD_LINES, CARD_PAGES, OPTION_MAX, fit, pagesOf, wrap, type Card, type Photo, type Response, type Status, type Todo } from "../../shared/contract.ts";

export const TOKEN = "test-token-3f9a";

export async function startFakeApi() {
  const cards = new Map<string, Card>();
  const keys = new Map<string, string>(); // idempotency key -> card id
  const changed = new Set<() => void>();
  const requests: string[] = [];
  const api = {
    url: "",
    requests,
    cards,
    polling: 0, // long polls held right now
    nextStatus: "queued" as Status, // what the gate decides
    gateReason: "asks go now",
    photo: null as Photo | null,
    responses: [] as Response[],
    todos: null as Todo[] | null, // null = switched off
    /** Break the next requests that match: reply with a status, or 0 to drop the connection after doing the work. */
    failures: [] as { match: string; status: number }[],
    creates: () => requests.filter((line) => line === "POST /v1/cards").length,
    close(id: string, change: Partial<Card>) {
      Object.assign(cards.get(id)!, change);
      for (const wake of [...changed]) wake();
    },
    last: () => [...cards.values()].at(-1)!,
    async stop() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };

  function add(input: any, text: string): Card {
    const card: Card = {
      id: `card-${cards.size + 1}`, module: "agents", source: input.source, text, pages: null, body: input.body ?? null, context: input.context ?? null,
      urgency: input.urgency ?? "normal", options: input.options ?? [], confirm: input.confirm ?? false,
      status: api.nextStatus, gate_reason: api.gateReason, answer: null, answered_via: null, repeats: 0,
      created_at: new Date().toISOString(), delivered_at: null, answered_at: null, expires_at: null,
    };
    cards.set(card.id, card);
    return card;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<[number, unknown]> {
    const url = new URL(req.url!, "http://fake");
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return [401, { error: "Wrong token." }];
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const input = raw ? JSON.parse(raw) : {};

    if (req.method === "POST" && url.pathname === "/v1/cards") {
      const { options = [], idempotency_key, dedupe_key, source } = input;
      if (idempotency_key && keys.has(idempotency_key)) return [200, cards.get(keys.get(idempotency_key)!)];
      if (options.length) {
        if (pagesOf({ text: input.text, pages: null, options }).length > CARD_PAGES) return [422, { error: `The question needs more than ${CARD_PAGES} pages.` }];
        if (options.some((option: string) => option.length > OPTION_MAX)) return [422, { error: "An option is too long." }];
        if (source === "refused") return [422, { error: `This source is not allowed ${TOKEN}.` }];
      }
      const old = cards.get(keys.get(`${source}/${dedupe_key}`) ?? "");
      const text = options.length ? wrap(input.text).join("\n") : fit(input.text, CARD_LINES).join("\n");
      if (old) return [200, Object.assign(old, { text, repeats: old.repeats + 1 })];
      const card = add(input, text);
      if (dedupe_key) keys.set(`${source}/${dedupe_key}`, card.id);
      if (idempotency_key) keys.set(idempotency_key, card.id);
      return [201, card];
    }
    if (url.pathname === "/v1/status") {
      return [200, { device: { last_seen_at: new Date(Date.now() - 5 * 60_000).toISOString(), battery: 81 }, counts: { queued: 0, held: 2, open_asks: 1 }, now_last_hour: 3 }];
    }
    if (url.pathname === "/v1/responses/next") return [200, { response: api.responses.shift() ?? null }];
    if (url.pathname === "/v1/todos") {
      if (!api.todos) return [403, { error: "To-dos are switched off in Helm." }];
      const { add = [], remove = [] } = input;
      const created_at = new Date().toISOString();
      api.todos = [...api.todos.filter((todo) => !remove.includes(todo.id)), ...add.map((text: string) => ({ id: `todo-${text}`, text, created_at }))];
      return [200, { todos: api.todos }];
    }
    if (url.pathname === "/v1/photos/latest") return api.photo ? [200, api.photo] : [404, { error: "There are no photos." }];
    const card = cards.get(url.pathname.replace("/v1/cards/", ""));
    if (!card) return [404, { error: "No such card." }];
    const wait = Number(url.searchParams.get("wait") ?? 0);
    if (wait > 25) return [400, { error: "wait is 0 to 25." }];
    if (wait > 0 && ["queued", "held", "delivered"].includes(card.status)) {
      api.polling++;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          changed.delete(done);
          resolve();
        };
        const timer = setTimeout(done, wait * 1000);
        changed.add(done);
        res.on("close", done);
      });
      api.polling--;
    }
    return [200, card];
  }

  const server = createServer(async (req, res) => {
    const line = `${req.method} ${req.url}`;
    requests.push(line);
    const at = api.failures.findIndex((failure) => line.startsWith(failure.match));
    const failure = at >= 0 ? api.failures.splice(at, 1)[0] : undefined;
    if (failure && failure.status > 0) {
      res.writeHead(failure.status, { "content-type": "application/json" }).end(JSON.stringify({ error: "The database is away." }));
      return;
    }
    const [status, body] = await handle(req, res);
    if (failure) return void res.destroy();
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return api;
}

export type FakeApi = Awaited<ReturnType<typeof startFakeApi>>;
