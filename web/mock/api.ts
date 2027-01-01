// A small stand-in for the server. It keeps
// everything in memory. For development and tests only; nothing in src/ uses it.
import {
  CARD_LINES, CARD_PAGES, type Controls, FEATURES, HELPER_TOKENS_A_DAY, OPTION_MAX, INFO_BAR_DEFAULT, afterWakeWord, canTalk, fit, isQuestion, menuOf, offsetMinutes, pagesOf, sayHint, toAscii, toScreen, todoPages, wrap,
  type Card, type DeviceEvent, type EventReply, type Feature, type Features, type Helper, type LogEntry, type Photo, type RemotePress, type ScreenCard, type Todo, type InfoBarData, type InfoBarSettings,
} from "../../shared/contract.ts";

export interface MockOptions {
  token: string;
  empty?: boolean;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const fail = (status: number, error: string) => json({ error }, status);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const isOpen = (c: Card) => ["queued", "held"].includes(c.status) || (isQuestion(c) && c.status === "delivered");

export class MockServer {
  cards: Card[] = []; // newest first
  log: LogEntry[] = []; // in the order it was written
  photos: Photo[] = [];
  presses: RemotePress[] = []; // of a remote
  infoBar: InfoBarSettings = INFO_BAR_DEFAULT;
  features: Features = { ...FEATURES };
  todos: Todo[] = [];
  agenda = ["Nothing today or tomorrow"]; // the calendar's pages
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
    const full = this.#put(card, minutesAgo);
    this.write("arrived", { card: full, note: full.gate_reason, at: full.created_at });
    return full;
  }

  /** Without a line in the log. */
  #put(card: Partial<Card> & { text: string }, minutesAgo = 0): Card {
    const created = new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const full: Card = {
      id: crypto.randomUUID(), module: "agents", pages: null, context: null, body: null, source: "test", urgency: "normal", options: [],
      confirm: false, status: "held", gate_reason: "held: no rule matched", answer: null, answered_via: null,
      repeats: 0, created_at: created, delivered_at: null, answered_at: null, expires_at: null, ...card,
    };
    this.cards.push(full);
    this.cards.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return full;
  }

  write(what: LogEntry["what"], entry: Partial<LogEntry> = {}) {
    this.log.push({ id: String(this.log.length + 1), at: new Date().toISOString(), what, note: null, drill: false, card: null, photo_id: null, ...entry });
  }

  seed() {
    const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
    this.device = { last_seen_at: new Date(Date.now() - 180_000).toISOString(), battery: 82 };
    this.features = { ...FEATURES, todo: true, calendar: true, search: true };
    this.agenda = ["14:00 Dentist\n16:30 Call Ann about the berth\nTomorrow\n- Ann's birthday\n09:00 Harbour fees"];
    this.todos = ["Buy batteries", "Call the harbour master about the berth", "Oil the wheel"].map((item, i) => ({ id: `t${i}`, text: item, created_at: inMinutes(i - 90) }));
    this.helper = { ...this.helper, ready: true, today: { calls: 3, tokens: 1_260 }, month: { calls: 41, input: 14_300, cached: 9_728, output: 2_105 }, balance: "4.98 USD" };
    const ago = (n: number) => inMinutes(-n);
    this.write("on", { at: ago(425) });
    this.write("photo", { at: ago(40), note: "What is this?", photo_id: null });
    this.write("gate", { at: ago(30) });
    const shipIt = this.add({ text: "Build 42 passed. Ship it?", source: "deploy-agent", options: ["Ship it", "Wait"], status: "delivered", gate_reason: "now: questions go straight through", expires_at: inMinutes(48), body: "Build 42 passed all 318 checks.\nChanges since build 41:\n- Faster search\n- Fix for the login redirect" }, 12);
    this.add({ text: "Delete the old backups?", source: "ops-agent", options: ["Delete", "Keep", "Ask later"], confirm: true, urgency: "high", status: "queued", gate_reason: "now: questions go straight through", expires_at: inMinutes(7) }, 3);
    this.add({ text: "helm: PR 12 merged", source: "github", gate_reason: "held: no rule matched", repeats: 3 }, 6);
    const declined = this.add({ text: "Card declined for hosting", source: "billing", urgency: "high", status: "delivered", gate_reason: "now: rule 2" }, 25);
    this.add({ text: "The nightly report is ready with 4 warnings to..", body: "The nightly report is ready with 4 warnings to look at before Monday's review.", source: "report-agent", urgency: "low", gate_reason: "held: quiet hours" }, 70);
    this.add({ text: "dependabot: bump vite", source: "github", status: "dropped", gate_reason: "dropped: rule 1" }, 95);
    const train = this.add({ text: "Book the 9:40 train?", source: "travel-agent", options: ["Book", "Skip"], status: "answered", answer: 0, answered_via: "glasses", answered_at: inMinutes(-200), gate_reason: "now: questions go straight through" }, 210);
    this.add({ text: "Reply to Sam's email?", source: "mail-agent", options: ["Yes", "No"], status: "expired", gate_reason: "held: hourly limit reached", expires_at: inMinutes(-300) }, 400);
    this.add({ text: "<b>hi</b><img src=x onerror", source: "uptime", gate_reason: "held: no rule matched" }, 420);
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
    if (route === "GET /healthz") return json({ ok: true, checked: "health" });
    if (request.headers.get("Authorization") !== `Bearer ${this.#token}`) return fail(401, "Wrong or missing token.");
    if (route === "POST /v1/active") return json({ off_in_s: this.offInS });
    const body = ["POST", "PUT"].includes(request.method) ? await request.json().catch(() => ({})) : {};
    return this.#route(route, url, body);
  };

  /** Taps do nothing while they are switched off. */
  #controls(): Controls {
    const { controls } = this.infoBar;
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
    if (route === "GET /v1/drill/remote") return this.#remote(Number(url.searchParams.get("after")), Number(url.searchParams.get("wait")));
    const photo = route.match(/^(GET|DELETE) \/v1\/photos\/([^/]+)$/);
    if (photo) return this.#onePhoto(photo[1], photo[2]);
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
          now_last_hour: this.#nowLastHour(),
          controls: this.#controls(),
          off_in_s: this.offInS,
        });
      case "GET /v1/cards": {
        const q = url.searchParams;
        let found = this.cards;
        if (q.get("before")) found = found.slice(found.findIndex((c) => c.id === q.get("before")) + 1);
        found = found.filter((c) => (!q.get("status") || c.status === q.get("status")) && (!q.get("questions") || isQuestion(c) === (q.get("questions") === "true")));
        return json({ cards: found.slice(0, Number(q.get("limit") ?? 50)) });
      }
      case "POST /v1/cards": {
        if (!text(body.text).trim() || !text(body.source)) return fail(400, "A card needs text and a source.");
        const lines = wrap(toAscii(body.text));
        const options: string[] = (body.options ?? []).map((o: unknown) => toAscii(text(o)).trim());
        if (options.length > 3 || new Set(options).size < options.length || options.some((o) => !o || o.length > OPTION_MAX)) {
          return fail(422, `Give up to 3 different options of at most ${OPTION_MAX} characters.`);
        }
        if (options.length && pagesOf({ text: toAscii(body.text), pages: null, options }).length > CARD_PAGES) return fail(422, `The question needs more than ${CARD_PAGES} pages.`);
        return this.#create({
          text: fit(toAscii(body.text), CARD_LINES).join("\n"), body: body.body ?? (lines.length > CARD_LINES ? body.text : null),
          source: body.source, urgency: body.urgency, options, confirm: body.confirm === true,
          expires_at: options.length ? new Date(Date.now() + (body.ttl_s ?? 3600) * 1000).toISOString() : null,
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
      case "POST /v1/drill/events":
        return this.#event(body as DeviceEvent);
      case "POST /v1/drill/glance":
        return this.#glance(body.seen as string[]);
      case "POST /v1/drill/info-bar": {
        const waiting = this.cards.filter((c) => c.status === "held" || (isQuestion(c) && c.status === "delivered"));
        const questions = waiting.filter(isQuestion).length;
        return json({
          show: this.infoBar, utc: Math.floor(Date.now() / 1000), offset_min: offsetMinutes(this.infoBar.timezone, new Date()),
          questions, cards: waiting.length - questions, battery: this.device.battery, talk: canTalk(this.features), menu: menuOf(this.features), controls: this.#controls(),
        } satisfies InfoBarData);
      }
      case "PUT /v1/features": {
        const { feature, on } = body as { feature: Feature; on: boolean };
        if (feature === "helper" && on && !this.helper.ready) return fail(409, "Helm's own agent needs a DeepSeek key in the server's settings first.");
        this.features = { ...this.features, [feature]: on };
        this.write("feature", { note: `${feature} ${on ? "on" : "off"}` });
        return json(this.features);
      }
      case "GET /v1/helper":
        return json({ ...this.helper, on: this.helper.ready && this.features.helper });
      case "PUT /v1/info-bar":
        this.infoBar = body as InfoBarSettings;
        this.write("info-bar");
        return json(this.infoBar);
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
      if (card) return json({ card: toScreen(card, this.infoBar) });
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
    const { agents, todo, calendar, search, helper } = this.features;
    if (!canTalk(this.features)) return fail(403, "Everything that listens is switched off in Helm.");
    const called = afterWakeWord(words);
    const card = this.cards.find((c) => c.id === card_id);
    const reply = (what: "said" | "searched" | "command" | "unheard", shown?: ScreenCard) => {
      this.write(what, { card, note: what === "said" ? (called ?? words) : words, drill: true });
      return json({ applied: true, ...(shown && { card: shown }) } satisfies EventReply);
    };
    const note = (why: string) => reply("unheard", { id: null, pages: [wrap(why).join("\n")], side: [], options: [], confirm: false, loops: false });
    if (module === "search" || card?.source === "Web search" || (search && !card && !called && !module && !/^(today|to-?do)/i.test(words))) {
      if (!search) return note("The web search is off");
      const sent = reply(card ? "said" : "searched");
      this.#create({ text: `What the web says about: ${words}`, source: "Web search", urgency: "high", body: words });
      return sent;
    }
    if (!card && !called && !module) {
      if (/^today/i.test(words)) {
        if (!calendar) return note("The calendar is off");
        return reply("command", toScreen(this.#put({ module: "calendar", source: "Calendar", text: "Calendar", pages: this.agenda, status: "delivered" }), this.infoBar));
      }
      if (!/^to-?do/i.test(words)) return note(sayHint(this.features));
      if (!todo) return note("To-dos are off");
      const pages = todoPages(this.todos);
      return reply("command", toScreen(this.#put({ module: "todo", source: "To-do list", text: "To-do list", pages: pages.map((page) => page.text), context: pages.map((page) => page.ids), status: "delivered" }), this.infoBar));
    }
    if (!agents) return note("Agents are off");
    const answer = reply("said");
    if (helper && this.helper.ready) this.#create({ text: "Aye, captain.", source: "Helm", urgency: "high" });
    return answer;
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
    this.write(({ answer: "answered", delivered: "shown", later: "later", timeout: "timeout" } as const)[event.type], { card, note, drill: true });
    return json({ applied: true });
  }

  #glance(seen: string[]): Response {
    const card = this.cards.findLast((c) => isQuestion(c) && ["held", "delivered"].includes(c.status) && !seen.includes(c.id))
      ?? this.cards.find((c) => !isQuestion(c) && c.status === "held");
    if (card && !isQuestion(card)) card.status = "delivered";
    this.write("looked", { card, drill: true });
    return json({ card: card ? toScreen(card, this.infoBar) : null });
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

  #create(card: Partial<Card> & { text: string }, key?: string): Response {
    const known = key && this.cards.find((c) => c.id === this.#keys.get(key));
    if (known) return json(known);
    const why = card.options?.length ? "a question" : card.urgency === "high" ? "high urgency" : null;
    const made = this.add({ ...card, urgency: card.urgency ?? "normal", status: why ? "queued" : "held", gate_reason: why ? `now: ${why}` : "held: not urgent" });
    if (key) this.#keys.set(key, made.id);
    return json(made, 201);
  }
}
