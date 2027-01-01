// A small stand-in for the server, which keeps everything in memory. For tests only.
import {
  FEATURES, TIME_STYLE, TOKENS_A_DAY, afterWakeWord, canTalk, isQuestion, menuOf, offsetMinutes, sayHint, titleOf, toScreen, todoPages, wrap,
  type Card, type DeepSeekUse, type DeviceEvent, type EventReply, type Feature, type Features, type InfoBarData, type LogEntry, type RemotePress, type ScreenCard, type TimeStyle, type Todo,
} from "../../shared/contract.ts";

const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (status: number, error: string) => json({ error }, status);
const isOpen = (c: Card) => ["queued", "held"].includes(c.status) || (isQuestion(c) && c.status === "delivered");

export class MockServer {
  cards: Card[] = []; // newest first
  log: LogEntry[] = []; // in the order it was written
  presses: RemotePress[] = []; // of the watch
  style: TimeStyle = TIME_STYLE; // as the page last said
  features: Features = { ...FEATURES };
  todos: Todo[] = [];
  agenda = ["Nothing today or tomorrow"]; // the calendar's pages
  use: Omit<DeepSeekUse, "on"> = { ready: true, limit: TOKENS_A_DAY, today: { calls: 0, tokens: 0 }, month: { calls: 0, input: 0, cached: 0, output: 0 }, balance: null };
  device: { last_seen_at: string | null; battery: number | null } = { last_seen_at: null, battery: null };
  requests: string[] = []; // "GET /v1/status", for tests
  /** Set to make the next matching request fail: a status, or 0 for no answer. */
  failNext: { match: string; status: number } | null = null;
  #token: string;

  constructor(token: string) {
    this.#token = token;
  }

  add(card: Partial<Card> & { text: string }, minutesAgo = 0): Card {
    const full = this.#put(card, minutesAgo);
    this.write("arrived", { card: full, note: full.gate_reason, at: full.created_at });
    return full;
  }

  /** Without a line in the log. */
  #put(card: Partial<Card> & { text: string }, minutesAgo = 0): Card {
    const created = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const full: Card = {
      id: crypto.randomUUID(), module: "agents", pages: null, context: null, body: null, source: "test", urgency: "normal", options: [],
      confirm: false, status: "held", gate_reason: "held: not urgent", answer: null, answered_via: null,
      repeats: 0, created_at: created, delivered_at: null, answered_at: null, expires_at: null, ...card,
    };
    this.cards.push(full);
    this.cards.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return full;
  }

  write(what: LogEntry["what"], entry: Partial<LogEntry> = {}) {
    this.log.push({ id: String(this.log.length + 1), at: new Date().toISOString(), what, note: null, card: null, ...entry });
  }

  /** Same shape as fetch, so tests can use it in place of the network. */
  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const route = `${request.method} ${url.pathname}`;
    this.requests.push(route);
    if (this.failNext && route.includes(this.failNext.match)) {
      const { status } = this.failNext;
      this.failNext = null;
      if (status === 0) throw new TypeError("Failed to fetch");
      return fail(status, "Made to fail.");
    }
    if (route === "GET /healthz") return json({ ok: true, checked: "health" });
    if (request.headers.get("Authorization") !== `Bearer ${this.#token}`) return fail(401, "Wrong or missing token.");
    const body = ["POST", "PUT"].includes(request.method) ? await request.json().catch(() => ({})) : {};
    return this.#route(route, url, body);
  };

  #route(route: string, url: URL, body: Record<string, any>): Response | Promise<Response> {
    for (const c of this.cards) {
      if (isOpen(c) && c.expires_at && Date.parse(c.expires_at) <= Date.now()) {
        c.status = "expired";
        this.write("expired", { card: c, at: c.expires_at });
      }
    }
    if (route.startsWith("GET /v1/device/next")) return this.#next(Number(url.searchParams.get("wait") ?? 0));
    if (route === "GET /v1/device/remote") return this.#remote(Number(url.searchParams.get("after")), Number(url.searchParams.get("wait")));
    const one = route.match(/^(GET|POST) \/v1\/cards\/([^/]+)(?:\/(answer|dismiss))?$/);
    if (one) return this.#oneCard(one[1], one[2], one[3], body);
    switch (route) {
      case "GET /v1/status":
        return json({
          device: this.device,
          features: this.features,
          counts: {
            queued: this.cards.filter((c) => c.status === "queued").length,
            held: this.cards.filter((c) => c.status === "held").length,
            open_asks: this.cards.filter((c) => isQuestion(c) && isOpen(c)).length,
          },
          now_last_hour: 0,
        });
      case "GET /v1/cards": {
        const q = url.searchParams;
        let found = this.cards;
        if (q.get("before")) found = found.slice(found.findIndex((c) => c.id === q.get("before")) + 1);
        found = found.filter((c) => (!q.get("questions") || isQuestion(c) === (q.get("questions") === "true")));
        return json({ cards: found.slice(0, Number(q.get("limit") ?? 50)) });
      }
      case "GET /v1/log": {
        const sorted = [...this.log].sort((a, b) => b.at.localeCompare(a.at) || Number(b.id) - Number(a.id));
        const from = url.searchParams.get("before") ? sorted.findIndex((entry) => entry.id === url.searchParams.get("before")) + 1 : 0;
        return json({
          entries: sorted.slice(from, from + Number(url.searchParams.get("limit") ?? 50)).map((entry) =>
            entry.card && entry.what !== "arrived" ? { ...entry, card: { ...entry.card, body: null } } : entry),
        });
      }
      case "POST /v1/device/events":
        return this.#event(body as DeviceEvent);
      case "POST /v1/device/glance":
        return this.#glance(body.seen as string[]);
      case "POST /v1/device/info-bar": {
        this.style = body as TimeStyle;
        const waits = this.cards.filter((c) => c.status === "held" || (isQuestion(c) && c.status === "delivered"));
        const questions = waits.filter(isQuestion).reverse();
        const cards = waits.filter((c) => !isQuestion(c));
        return json({
          hours24: this.style.hours24, utc: Math.floor(Date.now() / 1000), offset_min: offsetMinutes(this.style.timezone, new Date()), clock: this.features.clock,
          questions: questions.length, cards: cards.length, coming: [...questions, ...cards].map((c) => ({ id: c.id, title: titleOf(c) })), battery: this.device.battery, talk: canTalk(this.features), menu: menuOf(this.features),
        } satisfies InfoBarData);
      }
      case "PUT /v1/features": {
        const { feature, on } = body as { feature: Feature; on: boolean };
        if (feature === "search" && on && !this.use.ready) return fail(409, "The web search needs a Tavily key and a DeepSeek key in the server's settings first.");
        this.features = { ...this.features, [feature]: on };
        this.write("feature", { note: `${feature} ${on ? "on" : "off"}` });
        return json(this.features);
      }
      case "GET /v1/deepseek":
        return json({ ...this.use, on: this.features.todo || this.features.search });
      default:
        return fail(404, "No such route.");
    }
  }

  #oneCard(method: string, id: string, action: string | undefined, body: Record<string, any>): Response {
    const card = this.cards.find((c) => c.id === id);
    if (!card) return fail(404, "No such card.");
    if (method === "GET" && !action) return json(card);
    if (!isOpen(card)) return fail(409, "This card is already closed.");
    if (action === "dismiss") {
      card.status = "dismissed";
      this.write("dismissed", { card });
      return json(card);
    }
    if (!card.options[body.option]) return fail(422, "No such option.");
    Object.assign(card, { status: "answered", answer: body.option, answered_via: "web", answered_at: new Date().toISOString() });
    this.write("answered", { card, note: card.options[body.option] });
    return json(card);
  }

  async #next(wait: number): Promise<Response> {
    const end = Date.now() + wait * 1000;
    while (true) {
      const queued = this.cards.filter((c) => c.status === "queued");
      const card = queued.findLast(isQuestion) ?? queued.at(-1);
      if (card) return json({ card: toScreen(card, this.style) });
      if (Date.now() >= end) return new Response(null, { status: 204 });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async #remote(after: number, wait: number): Promise<Response> {
    const end = Date.now() + wait * 1000;
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 50)); // also with one there: a real one has some way to go
      const press = this.presses.find(({ id }) => id > after) ?? null;
      if (press || Date.now() >= end) return json({ press });
    }
  }

  /** What the wearer said, as the server takes it. */
  #said({ text: words, card_id, module }: Extract<DeviceEvent, { type: "said" }>): Response {
    const { agents, todo, calendar, search } = this.features;
    if (!canTalk(this.features)) return fail(403, "Everything that listens is switched off in Helm.");
    const called = afterWakeWord(words);
    const card = this.cards.find((c) => c.id === card_id);
    const reply = (what: "said" | "searched" | "command" | "unheard", shown?: ScreenCard) => {
      this.write(what, { card, note: what === "said" ? (called ?? words) : words });
      return json({ applied: true, ...(shown && { card: shown }) } satisfies EventReply);
    };
    const note = (why: string) => reply("unheard", { id: null, title: "", pages: [wrap(why).join("\n")], side: [], options: [], confirm: false, loops: false });
    if (module === "search" || card?.source === "Web search" || (search && !card && !called && !module && !/^(today|to-?do)/i.test(words))) {
      if (!search) return note("The web search is off");
      const sent = reply(card ? "said" : "searched");
      this.add({ text: `What the web says about: ${words}`, module: "search", source: "Web search", urgency: "high", body: words, status: "queued" });
      return sent;
    }
    if (!card && !called && !module) {
      if (/^today/i.test(words)) {
        if (!calendar) return note("The calendar is off");
        return reply("command", toScreen(this.#put({ module: "calendar", source: "Calendar", text: "Calendar", pages: this.agenda, status: "delivered" }), this.style));
      }
      if (!/^to-?do/i.test(words)) return note(sayHint(this.features));
      if (!todo) return note("To-dos are off");
      const pages = todoPages(this.todos);
      return reply("command", toScreen(this.#put({ module: "todo", source: "To-do list", text: "To-do list", pages: pages.map((page) => page.text), context: pages.map((page) => page.ids), status: "delivered" }), this.style));
    }
    if (card?.module === "todo") {
      const sent = reply("said");
      this.add({ text: `Done: ${words}`, module: "todo", source: "To-do list", urgency: "high", status: "queued" });
      return sent;
    }
    if (!agents) return note("Agents are off");
    return reply("said");
  }

  #event(event: DeviceEvent): Response {
    this.device = { last_seen_at: new Date().toISOString(), battery: ("battery" in event && event.battery) || this.device.battery };
    if (event.type === "status") return json({ applied: true });
    if (event.type === "said") return this.#said(event);
    if (event.type === "open") return this.#said({ ...event, type: "said", text: event.module === "calendar" ? "today" : "todo", module: undefined });
    const card = this.cards.find((c) => c.id === event.card_id);
    if (!card || !isOpen(card)) return json({ applied: false });
    const note = event.type === "answer" ? card.options[event.option] : null;
    if (event.type === "answer") Object.assign(card, { status: "answered", answer: event.option, answered_via: "glasses", answered_at: new Date().toISOString() });
    else card.status = event.type === "delivered" ? "delivered" : "held";
    this.write(({ answer: "answered", delivered: "shown", later: "later", timeout: "timeout" } as const)[event.type], { card, note });
    return json({ applied: true });
  }

  #glance(seen: string[]): Response {
    const card = this.cards.findLast((c) => isQuestion(c) && ["held", "delivered"].includes(c.status) && !seen.includes(c.id))
      ?? this.cards.find((c) => !isQuestion(c) && c.status === "held");
    if (card && !isQuestion(card)) card.status = "delivered";
    this.write("looked", { card });
    return json({ card: card ? toScreen(card, this.style) : null });
  }
}
