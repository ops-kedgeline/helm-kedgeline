import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requireToken } from "./auth.ts";
import { type DeepSeekUse, TOKENS_A_DAY } from "../../shared/contract.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { createDeepSeek } from "./deepseek.ts";
import { InfoBar } from "./info-bar.ts";
import { Answer, Event, GlanceRequest, InfoBarRequest, ListQuery, LogQuery, NewCard, RemoteMove, RemoteQuery, ResponseQuery, Switch, TodoChange, WaitQuery, Words } from "./input.ts";
import { readBody, readQuery } from "./input.ts";
import { readLog } from "./log.ts";
import { AgentsModule } from "./modules/agents.ts";
import { SearchModule } from "./modules/search.ts";
import { CalendarModule } from "./modules/calendar.ts";
import { TodoModule } from "./modules/todo.ts";
import { Remote } from "./remote.ts";
import { Responses } from "./responses.ts";
import { Screen } from "./screen.ts";
import { createSearch } from "./search.ts";
import { Settings } from "./settings.ts";
import { createTodoAgent } from "./todo-agent.ts";
import { Turns } from "./turns.ts";
import { type Tokens, Usage } from "./usage.ts";

const MAX_BODY = 256 * 1024;

export interface AppOptions {
  db: Db;
  config: Config;
  clock: () => Date;
  /** For the calendar, the web search and DeepSeek. Tests bring pretend ones. */
  fetch?: typeof globalThis.fetch;
}

/** The whole HTTP API, without opening a port. */
export function createApp({ db, config, clock, fetch = globalThis.fetch }: AppOptions): Hono {
  const key = config.deepseekKey;
  const turns = new Turns(db, clock, {
    ...(!(key && config.tavilyKey) && { search: "The web search needs a Tavily key and a DeepSeek key in the server's settings first." }),
    ...(!config.icloud && { calendar: "The calendar needs your Apple Account and an app-specific password in the server's settings first." }),
    ...(!config.remoteToken && { remote: "The watch needs a REMOTE_TOKEN in the server's settings first." }),
  });
  const infoBar = new InfoBar(turns);
  const settings = new Settings(turns);
  const responses = new Responses(turns);
  const remote = new Remote(turns);
  const screen = new Screen(turns, responses);

  const usage = new Usage(turns);
  const addUsage = (tokens: Tokens) => usage.add(tokens);
  const deepseek = key ? createDeepSeek({ key, addUsage, fetch }) : undefined;
  const todo = new TodoModule({ turns, screen, usage, agent: key ? createTodoAgent({ key, addUsage, fetch }) : undefined });
  const calendar = new CalendarModule({ turns, responses, login: config.icloud, fetch });
  const search = new SearchModule({ screen, usage, search: key && config.tavilyKey ? createSearch({ tavilyKey: config.tavilyKey, deepseekKey: key, addUsage, fetch }) : undefined });
  for (const module of [todo, calendar, search, new AgentsModule(responses)]) screen.add(module);
  void calendar.prepare(); // so that the first look is quick

  const device = new Hono();
  device.use(requireToken(config.deviceToken, config.apiToken)); // the web app shows the glasses' display too
  device.get("/next", async (c) => {
    const { wait } = readQuery(c, WaitQuery);
    const card = await screen.next(wait * 1000, c.req.raw.signal);
    return card ? c.json({ card }) : c.body(null, 204);
  });
  device.post("/events", async (c) => c.json(await screen.event(await readBody(c, Event))));
  device.post("/glance", async (c) => c.json(await screen.glance(await readBody(c, GlanceRequest))));
  device.post("/info-bar", async (c) => c.json(await infoBar.now(await readBody(c, InfoBarRequest))));
  device.get("/remote", async (c) => {
    const { wait, after } = readQuery(c, RemoteQuery);
    return c.json({ press: await remote.next(after, wait * 1000, c.req.raw.signal) });
  });
  device.all("*", (c) => c.notFound()); // so that unknown device paths never reach the API token below

  const api = new Hono();
  api.use(requireToken(config.apiToken));
  api.post("/cards", async (c) => {
    const { card, created } = await screen.publish("agents", await readBody(c, NewCard));
    return c.json(card, created ? 201 : 200);
  });
  api.get("/cards", async (c) => c.json({ cards: await screen.list(readQuery(c, ListQuery)) }));
  api.get("/cards/:id", async (c) => {
    const { wait } = readQuery(c, WaitQuery);
    return c.json(await screen.get(id(c.req.param("id")), wait * 1000, c.req.raw.signal));
  });
  api.post("/cards/:id/answer", async (c) => {
    const { option } = await readBody(c, Answer);
    return c.json(await screen.answer(id(c.req.param("id")), option));
  });
  api.post("/cards/:id/dismiss", async (c) => c.json(await screen.dismiss(id(c.req.param("id")))));
  api.put("/features", async (c) => {
    const { feature, on } = await readBody(c, Switch);
    const features = await settings.switch(feature, on);
    if (on) void calendar.prepare();
    return c.json(features);
  });
  api.get("/responses/next", async (c) => {
    const { wait, source } = readQuery(c, ResponseQuery);
    return c.json({ response: await responses.next(source, wait * 1000, c.req.raw.signal) });
  });
  api.get("/todos", async (c) => c.json({ todos: await todo.todos() }));
  api.post("/todos", async (c) => c.json({ todos: await todo.todos(await readBody(c, TodoChange)) }));
  api.get("/deepseek", async (c) => {
    const { features } = await settings.status();
    const on = features.todo || features.search; // off = nothing is sent to DeepSeek
    const use: DeepSeekUse = { ready: Boolean(deepseek), on, limit: TOKENS_A_DAY, ...(await usage.used()), balance: deepseek && on ? await deepseek.balance() : null };
    return c.json(use);
  });
  api.get("/log", async (c) => c.json({ entries: await readLog(turns, readQuery(c, LogQuery)) }));
  api.get("/status", async (c) => c.json(await settings.status()));

  const app = new Hono();
  app.use(
    "/v1/*",
    cors({ origin: config.webOrigins, allowHeaders: ["Authorization", "Content-Type"], maxAge: 86_400 }),
  );
  app.use(bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: "The body is larger than 256 KB." }, 413) }));
  app.get("/healthz", (c) => c.json({ ok: true, checked: "health" }));
  app.route("/v1/device", device);
  // Before the API's routes: this key opens nothing else, because a shortcut keeps it in plain text
  if (config.remoteToken) {
    app.post("/v1/remote/:move", requireToken(config.remoteToken), async (c) => {
      const { data: move } = RemoteMove.safeParse(c.req.param("move"));
      if (!move) return c.notFound();
      await remote.press(move === "speak" ? { move, ...(await readBody(c, Words)) } : { move });
      return c.json({ ok: true, pressed: move }); // the watch shows this
    });
  }
  app.route("/v1", api);
  app.notFound((c) => c.json({ error: "There is nothing at this address." }, 404));
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    console.error(`${c.req.method} failed:`, error.message);
    return c.json({ error: "Something went wrong on the server." }, 500);
  });
  return app;
}

/** IDs are UUIDs. Anything else cannot exist. */
function id(value: string): string {
  if (!/^[0-9a-f-]{36}$/.test(value)) throw new HTTPException(404, { message: "There is nothing with this ID." });
  return value;
}
