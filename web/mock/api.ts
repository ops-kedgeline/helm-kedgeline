// A small stand-in for the server. It keeps
// everything in memory. For development and tests only; nothing in src/ uses it.
import {
  ASK_LINES, CARD_LINES, COLS, type Controls, FEATURES, HELPER_TOKENS_A_DAY, OPTION_MAX, TODOS_MAX, TODO_LINES, TODO_MAX, WAKE_WORD, WATCH_DEFAULT, command, fit, offsetMinutes, toAscii, todoPages, wrap,
  type Card, type DeviceEvent, type EventReply, type Feature, type Features, type GateSettings, type Helper, type LogEntry, type Photo, type Todo, type Urgency, type Watch, type WatchSettings,
} from "../../shared/contract.ts";

interface StoredHook {
  id: string;
  name: string;
  template: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface MockOptions {
  token: string;
  empty?: boolean;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (status: number, error: string) => json({ error }, status);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const isOpen = (c: Card) => ["queued", "held"].includes(c.status) || (c.kind === "ask" && c.status === "delivered");

export class MockServer {
  cards: Card[] = []; // newest first
  hooks: StoredHook[] = [];
  log: LogEntry[] = []; // in the order it was written
  photos: Photo[] = [];
  gate: GateSettings = { rules: [], quiet: null, max_now_per_hour: 12 };
  watch: WatchSettings = WATCH_DEFAULT;
  features: Features = { ...FEATURES };
  todos: Todo[] = [];
  helper: Omit<Helper, "on"> = { ready: false, limit: HELPER_TOKENS_A_DAY, today: { calls: 0, tokens: 0 }, month: { calls: 0, input: 0, cached: 0, output: 0 }, balance: null };
  device: { last_seen_at: string | null; battery: number | null } = { last_seen_at: null, battery: null };
  offInS: number | null = null;
  requests: string[] = []; // "GET /v1/status", for tests
  /** Set to make the next matching request fail: a status, or 0 for no answer. */
  failNext: { match: string; status: number } | null = null;
  #token: string;
  #keys = new Map<string, string>();

  constructor(options: MockOptions) {
    this.#token = options.token;
    if (!options.empty) this.seed();
  }

  add(card: Partial<Card> & { text: string }, minutesAgo = 0): Card {
    const created = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const full: Card = {
      id: crypto.randomUUID(), kind: "info", body: null, source: "test", urgency: "normal", options: [],
      confirm: false, status: "held", gate_reason: "held: no rule matched", answer: null, answered_via: null,
      repeats: 0, created_at: created, delivered_at: null, answered_at: null, expires_at: null, ...card,
    };
    this.cards.push(full);
    this.cards.sort((a, b) => b.created_at.localeCompare(a.created_at));
    this.write("arrived", { card: full, note: full.gate_reason, at: created });
    return full;
  }

  write(what: LogEntry["what"], entry: Partial<LogEntry> = {}) {
    this.log.push({ id: String(this.log.length + 1), at: new Date().toISOString(), what, note: null, drill: false, card: null, photo_id: null, ...entry });
  }

  seed() {
    const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
    this.device = { last_seen_at: new Date(Date.now() - 180_000).toISOString(), battery: 82 };
    this.gate = {
      rules: [
        { source: "github", contains: "dependabot", action: "drop" },
        { source: "billing", urgency: "high", action: "now" },
      ],
      quiet: { start: "22:00", end: "07:00", timezone: "Europe/London" },
      max_now_per_hour: 12,
    };
    this.hooks = [
      { id: "h1", name: "github", template: "{{repository.name}}: {{action}}", created_at: new Date(Date.now() - 9e8).toISOString(), last_used_at: new Date(Date.now() - 6e5).toISOString() },
      { id: "h2", name: "uptime", template: null, created_at: new Date(Date.now() - 2e8).toISOString(), last_used_at: null },
    ];
    this.features = { ...FEATURES, todo: true };
    this.todos = ["Buy batteries", "Call the harbour master about the berth", "Oil the wheel"].map((item, i) => ({ id: `t${i}`, text: item, created_at: inMinutes(i - 90) }));
    this.helper = { ...this.helper, ready: true, today: { calls: 3, tokens: 1_260 }, month: { calls: 41, input: 14_300, cached: 9_728, output: 2_105 }, balance: "4.98 USD" };
    const ago = (n: number) => inMinutes(-n);
    this.write("on", { at: ago(425) });
    this.write("photo", { at: ago(40), note: "What is this?", photo_id: null });
    this.write("gate", { at: ago(30) });
    const shipIt = this.add({ kind: "ask", text: "Build 42\npassed. Ship\nit?", source: "deploy-agent", options: ["Ship it", "Wait"], status: "delivered", gate_reason: "now: questions go straight through", expires_at: inMinutes(48), body: "Build 42 passed all 318 checks.\nChanges since build 41:\n- Faster search\n- Fix for the login redirect" }, 12);
    this.add({ kind: "ask", text: "Delete the\nold backups?", source: "ops-agent", options: ["Delete", "Keep", "Ask later"], confirm: true, urgency: "high", status: "queued", gate_reason: "now: questions go straight through", expires_at: inMinutes(7) }, 3);
    this.add({ text: "helm: PR 12\nmerged", source: "github", gate_reason: "held: no rule matched", repeats: 3 }, 6);
    const declined = this.add({ text: "Card declined\nfor hosting", source: "billing", urgency: "high", status: "delivered", gate_reason: "now: rule 2" }, 25);
    this.add({ text: "The nightly\nreport is\nready with 4\nwarnings to..", body: "The nightly report is ready with 4 warnings to look at before Monday's review.", source: "report-agent", urgency: "low", gate_reason: "held: quiet hours" }, 70);
    this.add({ text: "dependabot:\nbump vite", source: "github", status: "dropped", gate_reason: "dropped: rule 1" }, 95);
    const train = this.add({ kind: "ask", text: "Book the 9:40\ntrain?", source: "travel-agent", options: ["Book", "Skip"], status: "answered", answer: 0, answered_via: "glasses", answered_at: inMinutes(-200), gate_reason: "now: questions go straight through" }, 210);
    this.add({ kind: "ask", text: "Reply to\nSam's email?", source: "mail-agent", options: ["Yes", "No"], status: "expired", gate_reason: "held: hourly limit reached", expires_at: inMinutes(-300) }, 400);
    this.add({ text: "<b>hi</b><img\nsrc=x onerror", source: "uptime", gate_reason: "held: no rule matched" }, 420);
    this.write("shown", { card: train, at: ago(209) });
    this.write("answered", { card: train, note: "Book", at: ago(200) });
    this.write("shown", { card: declined, at: ago(25) });
    this.write("shown", { card: shipIt, at: ago(11), drill: true });
    this.write("looked", { note: "2 new\nhelm: PR 12\nThe nightly", at: ago(5) });
    this.write("repeated", { card: this.cards.find((c) => c.repeats > 0)!, at: ago(4) });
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
    if (route === "GET /healthz") return json({ ok: true });
    if (request.headers.get("Authorization") !== `Bearer ${this.#token}`) return fail(401, "Wrong or missing token.");
    if (route === "POST /v1/active") return json({ off_in_s: this.offInS });
    const body = ["POST", "PUT"].includes(request.method) ? await request.json().catch(() => ({})) : {};
    return this.#route(route, url, body);
  };

  /** Taps do nothing while they are switched off. */
  #controls(): Controls {
    const { controls } = this.watch;
    return this.features.taps ? controls : { ...controls, tap: "none", double_tap: "none", triple_tap: "none" };
  }

  #route(route: string, url: URL, body: Record<string, any>): Response | Promise<Response> {
    for (const c of this.cards) {
      if (isOpen(c) && c.expires_at && Date.parse(c.expires_at) <= Date.now()) {
        c.status = "expired";
        this.write("expired", { card: c, at: c.expires_at });
      }
    }
    if (route.startsWith("GET /v1/drill/next")) return this.#next(Number(url.searchParams.get("wait") ?? 0));
    const photo = route.match(/^(GET|DELETE) \/v1\/photos\/([^/]+)$/);
    if (photo) return this.#onePhoto(photo[1], photo[2]);
    if (route.startsWith("POST /v1/drill/hooks/")) {
      const hook = this.hooks.find((h) => h.id === route.split("/").pop());
      if (!hook) return fail(404, "No such webhook.");
      return this.#create({ text: fit(toAscii(text(body.title) || `${hook.name}: new event`), CARD_LINES).join("\n"), source: hook.name }, undefined, true);
    }
    const one = route.match(/^(GET|POST) \/v1\/cards\/([^/]+)(?:\/(answer|dismiss))?$/);
    if (one) return this.#oneCard(one[1], one[2], one[3], body);
    if (route.startsWith("DELETE /v1/hooks/")) {
      const id = route.split("/").pop();
      if (!this.hooks.some((h) => h.id === id)) return fail(404, "No such webhook.");
      this.hooks = this.hooks.filter((h) => h.id !== id);
      return json({ off_in_s: this.offInS });
    }
    switch (route) {
      case "GET /v1/status":
        return json({
          device: this.device,
          features: this.features,
          counts: {
            queued: this.cards.filter((c) => c.status === "queued").length,
            held: this.cards.filter((c) => c.status === "held").length,
            open_asks: this.cards.filter((c) => c.kind === "ask" && isOpen(c)).length,
          },
          now_last_hour: this.#nowLastHour(),
          controls: this.#controls(),
          off_in_s: this.offInS,
        });
      case "GET /v1/cards": {
        const q = url.searchParams;
        let found = this.cards;
        if (q.get("before")) found = found.slice(found.findIndex((c) => c.id === q.get("before")) + 1);
        found = found.filter((c) => (!q.get("status") || c.status === q.get("status")) && (!q.get("kind") || c.kind === q.get("kind")));
        return json({ cards: found.slice(0, Number(q.get("limit") ?? 50)) });
      }
      case "POST /v1/cards": {
        if (!text(body.text).trim() || !text(body.source)) return fail(400, "A card needs text and a source.");
        const lines = wrap(toAscii(body.text));
        return this.#create({
          text: fit(toAscii(body.text), CARD_LINES).join("\n"),
          body: body.body ?? (lines.length > CARD_LINES ? body.text : null),
          source: body.source, urgency: body.urgency,
        }, body.dedupe_key);
      }
      case "POST /v1/asks": {
        const options: string[] = (body.options ?? []).map((o: unknown) => toAscii(text(o)).trim());
        const lines = wrap(toAscii(text(body.question)));
        if (lines.length === 0) return fail(400, "An ask needs a question.");
        if (lines.length > ASK_LINES) return fail(422, `The question needs ${lines.length} lines and only ${ASK_LINES} fit.`);
        if (options.length < 2 || options.length > 3 || new Set(options).size < options.length || options.some((o) => !o || o.length > OPTION_MAX)) {
          return fail(422, `Give 2 or 3 different options of at most ${OPTION_MAX} characters.`);
        }
        return this.#create({
          kind: "ask", text: lines.join("\n"), options, source: body.source, urgency: body.urgency, confirm: body.confirm === true,
          expires_at: new Date(Date.now() + (body.ttl_s ?? 3600) * 1000).toISOString(),
        }, body.idempotency_key);
      }
      case "GET /v1/log": {
        const sorted = [...this.log].sort((a, b) => b.at.localeCompare(a.at) || Number(b.id) - Number(a.id));
        const from = url.searchParams.get("before") ? sorted.findIndex((entry) => entry.id === url.searchParams.get("before")) + 1 : 0;
        return json({
          entries: sorted.slice(from, from + Number(url.searchParams.get("limit") ?? 50)).map((entry) =>
            entry.card && entry.what !== "arrived" ? { ...entry, card: { ...entry.card, body: null } } : entry),
        });
      }
      case "POST /v1/photos": {
        const { image, note } = body as Photo;
        const made = { id: crypto.randomUUID(), note, created_at: new Date().toISOString() };
        this.photos.push({ ...made, image });
        this.write("photo", { note, photo_id: made.id });
        return json(made, 201);
      }
      case "POST /v1/drill/events":
        return this.#event(body as DeviceEvent);
      case "POST /v1/drill/glance":
        return this.#glance(body.seen as string[]);
      case "POST /v1/drill/watch": {
        const waiting = this.cards.filter((c) => c.status === "held" || (c.kind === "ask" && c.status === "delivered"));
        const questions = waiting.filter((c) => c.kind === "ask").length;
        return json({
          show: this.watch, utc: Math.floor(Date.now() / 1000), offset_min: offsetMinutes(this.watch.timezone, new Date()),
          questions, cards: waiting.length - questions, battery: this.device.battery, talk: this.features.agents || this.features.todo, controls: this.#controls(),
        } satisfies Watch);
      }
      case "PUT /v1/features": {
        const { feature, on } = body as { feature: Feature; on: boolean };
        if (feature === "helper" && on && !this.helper.ready) return fail(409, "Helm's own agent needs a DeepSeek key in the server's settings first.");
        this.features = { ...this.features, [feature]: on };
        this.write("feature", { note: `${feature} ${on ? "on" : "off"}` });
        return json(this.features);
      }
      case "GET /v1/todos":
        return this.features.todo ? json({ todos: this.todos }) : fail(403, "To-dos are switched off in Helm.");
      case "POST /v1/todos":
        return this.features.todo ? this.#changeTodos(body) : fail(403, "To-dos are switched off in Helm.");
      case "GET /v1/helper":
        return json({ ...this.helper, on: this.helper.ready && this.features.helper });
      case "PUT /v1/watch":
        this.watch = body as WatchSettings;
        this.write("watch");
        return json(this.watch);
      case "GET /v1/gate":
        return json(this.gate);
      case "PUT /v1/gate":
        this.gate = body as GateSettings;
        this.write("gate");
        return json(this.gate);
      case "GET /v1/hooks":
        return json({ hooks: this.hooks });
      case "POST /v1/hooks": {
        if (!text(body.name).trim()) return fail(400, "A webhook needs a name.");
        const hook = { id: crypto.randomUUID().slice(0, 8), name: body.name, template: body.template ?? null, created_at: new Date().toISOString(), last_used_at: null };
        this.hooks.push(hook);
        return json({ ...hook, path: `/hooks/${hook.id}/${crypto.randomUUID().replaceAll("-", "")}` }, 201);
      }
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
      const card = queued.findLast((c) => c.kind === "ask") ?? queued.at(-1);
      if (card) return json({ card });
      if (Date.now() >= end) return new Response(null, { status: 204 });
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  #changeTodos({ add = [], remove = [] }: { add?: string[]; remove?: string[] }): Response {
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    const left = this.todos.filter((t) => !remove.includes(t.id));
    const list = [...left];
    for (const item of add.map((one) => toAscii(text(one)).replace(/\s+/g, " ").trim())) {
      if (!item || item.length > TODO_MAX || wrap(item, COLS - 2).length > TODO_LINES) return fail(422, `A to-do needs 1 to ${TODO_MAX} characters, on at most ${TODO_LINES} lines.`);
      if (!list.some((t) => same(t.text, item))) list.push({ id: crypto.randomUUID(), text: item, created_at: new Date().toISOString() });
    }
    if (list.length > TODOS_MAX) return fail(422, `The list holds at most ${TODOS_MAX}.`);
    const tell = (word: string, some: Todo[]) => some.length && this.write("todo", { note: `${word}: ${some.map((t) => t.text).join(", ")}` });
    tell("done", this.todos.filter((t) => !left.includes(t)));
    tell("added", list.slice(left.length));
    this.todos = list;
    return json({ todos: list });
  }

  /** What the wearer said, as the server takes it. */
  #message({ text: words, card_id, todo_ids }: Extract<DeviceEvent, { type: "message" }>): Response {
    const { agents, todo, helper } = this.features;
    if (!agents && !todo) return fail(403, "Agents and to-dos are switched off in Helm.");
    const said = command(words);
    const about = card_id !== undefined || todo_ids !== undefined;
    const reply = (what: "said" | "command" | "unheard", more: Omit<EventReply, "applied"> = {}) => {
      this.write(what, { card: this.cards.find((c) => c.id === card_id), note: said.to === "agents" ? said.text : words, drill: true });
      return json({ applied: true, ...more } satisfies EventReply);
    };
    if (!about && said.to === "todo") return todo ? reply("command", { todos: todoPages(this.todos) }) : reply("unheard", { show: "To-dos are off" });
    if (!about && said.to === "nobody") return reply("unheard", { show: wrap(`Say "${WAKE_WORD}" first, or "todo"`).join("\n") });
    if (!agents) return reply("unheard", { show: "Agents are off" });
    const answer = reply("said");
    if (helper && this.helper.ready) this.#create({ text: "Aye, captain.", source: "Helm", urgency: "high" });
    return answer;
  }

  #event(event: DeviceEvent): Response {
    this.device = { last_seen_at: new Date().toISOString(), battery: ("battery" in event && event.battery) || this.device.battery };
    if (event.type === "status") return json({ applied: true });
    if (event.type === "message") return this.#message(event);
    const card = this.cards.find((c) => c.id === event.card_id);
    if (!card || !isOpen(card)) return json({ applied: false });
    const note = event.type === "answer" ? card.options[event.option] : null;
    if (event.type === "answer") Object.assign(card, { status: "answered", answer: event.option, answered_via: "glasses", answered_at: new Date().toISOString() });
    else card.status = event.type === "delivered" ? "delivered" : "held";
    this.write(({ answer: "answered", delivered: "shown", later: "later", timeout: "timeout" } as const)[event.type], { card, note, drill: true });
    return json({ applied: true });
  }

  #glance(seen: string[]): Response {
    const card = this.cards.findLast((c) => c.kind === "ask" && ["held", "delivered"].includes(c.status) && !seen.includes(c.id))
      ?? this.cards.find((c) => c.kind === "info" && c.status === "held");
    if (card?.kind === "info") card.status = "delivered";
    this.write("looked", { card, drill: true });
    return json(card ? { kind: "card", card } : { kind: "empty" });
  }

  #onePhoto(method: string, id: string): Response {
    const photo = this.photos.find((p) => p.id === id);
    if (!photo) return fail(404, "There is no such photo.");
    if (method === "GET") return json(photo);
    this.photos = this.photos.filter((p) => p !== photo);
    for (const entry of this.log) if (entry.photo_id === id) entry.photo_id = null;
    return new Response(null, { status: 204 });
  }

  #nowLastHour() {
    const since = Date.now() - 3_600_000;
    return this.cards.filter((c) => ["queued", "delivered"].includes(c.status) && Date.parse(c.created_at) > since).length;
  }

  #create(card: Partial<Card> & { text: string }, key?: string, drill = false): Response {
    const known = key && this.cards.find((c) => c.id === this.#keys.get(key));
    if (known) return json(known);
    const [action, why] = this.#decide(card);
    const status = ({ now: "queued", hold: "held", drop: "dropped" } as const)[action];
    const made = this.add({ ...card, urgency: card.urgency ?? "normal", status, gate_reason: why });
    this.log.at(-1)!.drill = drill;
    if (key) this.#keys.set(key, made.id);
    return json(made, 201);
  }

  #decide(card: Partial<Card> & { text: string }): ["now" | "hold" | "drop", string] {
    const urgency: Urgency = card.urgency ?? "normal";
    const ask = card.kind === "ask";
    const at = this.gate.rules.findIndex((r) =>
      (!r.source || r.source.toLowerCase() === card.source?.toLowerCase()) &&
      (!r.urgency || r.urgency === urgency) &&
      (!r.contains || `${card.text}\n${card.body ?? ""}`.toLowerCase().includes(r.contains.toLowerCase())));
    let action = at >= 0 ? this.gate.rules[at].action : ask || urgency === "high" ? "now" : "hold";
    const why = at >= 0 ? `rule ${at + 1}` : ask ? "questions go straight through" : urgency === "high" ? "high urgency" : "no rule matched";
    if (action === "drop" && ask) return ["hold", `held: ${why}, questions are never dropped`];
    if (action === "drop") return ["drop", `dropped: ${why}`];
    if (action === "now" && !(ask && urgency === "high")) {
      if (this.#quietNow()) return ["hold", "held: quiet hours"];
      if (this.#nowLastHour() >= this.gate.max_now_per_hour) return ["hold", "held: hourly limit reached"];
    }
    return [action, `${action === "now" ? "now" : "held"}: ${why}`];
  }

  #quietNow() {
    const quiet = this.gate.quiet;
    if (!quiet) return false;
    const now = new Date().toLocaleTimeString("en-GB", { timeZone: quiet.timezone, hour: "2-digit", minute: "2-digit" });
    return quiet.start < quiet.end ? now >= quiet.start && now < quiet.end : now >= quiet.start || now < quiet.end;
  }
}
