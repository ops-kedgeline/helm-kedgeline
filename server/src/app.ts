import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requireToken } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { createHelper } from "./helper.ts";
import type { Idle } from "./idle.ts";
import { InfoBar } from "./info-bar.ts";
import { Answer, Event, Gate, GlanceRequest, InfoBarInput, InfoBarRequest, ListQuery, LogQuery, NewCard, NewHook, NewPhoto, RemoteMove, RemoteQuery, ResponseQuery, Switch, TodoChange, WaitQuery, Words } from "./input.ts";
import { readBody, readJson, readQuery } from "./input.ts";
import { readLog } from "./log.ts";
import { AgentsModule } from "./modules/agents.ts";
import { HelperModule } from "./modules/helper.ts";
import { SearchModule } from "./modules/search.ts";
import { CalendarModule } from "./modules/calendar.ts";
import { TodoModule } from "./modules/todo.ts";
import { WebhooksModule } from "./modules/webhooks.ts";
import { Photos } from "./photos.ts";
import { Remote } from "./remote.ts";
import { Responses } from "./responses.ts";
import { Screen } from "./screen.ts";
import { createSearch } from "./search.ts";
import { Settings } from "./settings.ts";
import { Turns } from "./turns.ts";
import { Usage } from "./usage.ts";

const MAX_BODY = 256 * 1024;

export interface AppOptions {
  db: Db;
  config: Config;
  clock: () => Date;
  /** Set when the server turns itself off while nobody uses the web app. */
  idle?: Idle;
  /** Makes Helm's own agent, when there is a key for it. Tests bring a pretend one. */
  makeHelper?: typeof createHelper;
  /** For the calendar and the web search. Tests bring pretend ones. */
  fetch?: typeof globalThis.fetch;
}

/** The whole HTTP API, without opening a port. */
export function createApp({ db, config, clock, idle, makeHelper = createHelper, fetch }: AppOptions): Hono {
  const key = config.deepseekKey;
  const turns = new Turns(db, clock, {
    ...(!key && { helper: "Helm's own agent needs a DeepSeek key in the server's settings first." }),
    ...(!(key && config.tavilyKey) && { search: "The web search needs a Tavily key and a DeepSeek key in the server's settings first." }),
    ...(!config.icloud && { calendar: "The calendar needs your Apple Account and an app-specific password in the server's settings first." }),
    ...(!config.remoteToken && { remote: "The watch remote needs a REMOTE_TOKEN in the server's settings first." }),
  });
  const infoBar = new InfoBar(turns);
  const settings = new Settings(turns);
  const photos = new Photos(turns);
  const responses = new Responses(turns);
  const remote = new Remote(turns);
  const screen = new Screen(turns, responses);

  const todo = new TodoModule(turns, responses);
  const calendar = new CalendarModule({ turns, responses, login: config.icloud, fetch });
  const webhooks = new WebhooksModule(turns, responses, screen);
  const usage = new Usage(turns);
  const helper = new HelperModule({ turns, responses, screen, todo, usage, key, makeHelper });
  const search = new SearchModule({
    screen, usage, search: key && config.tavilyKey ? createSearch({ tavilyKey: config.tavilyKey, deepseekKey: key, addUsage: (tokens) => usage.add(tokens), fetch }) : undefined,
  });
  for (const module of [todo, calendar, search, webhooks, helper, new AgentsModule(responses)]) screen.add(module);
  helper.wake(); // something may have been said before the server stopped
  void calendar.prepare(); // so that the first look is quick

  const takeEvent = async (c: Context, drill: boolean) => {
    const event = await readBody(c, Event);
    const reply = await screen.event(event, drill);
    if (event.type === "said") helper.wake();
    return c.json(reply);
  };

  const device = new Hono();
  device.use(requireToken(config.deviceToken));
  device.get("/next", async (c) => {
    const { wait } = readQuery(c, WaitQuery);
    const card = await screen.next(wait * 1000, c.req.raw.signal);
    return card ? c.json({ card }) : c.body(null, 204);
  });
  device.post("/events", (c) => takeEvent(c, false));
  device.post("/glance", async (c) => c.json(await screen.glance(await readBody(c, GlanceRequest))));
  device.post("/info-bar", async (c) => c.json(await infoBar.now((await readBody(c, InfoBarRequest)).battery)));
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
  api.get("/gate", async (c) => c.json(await settings.gate()));
  api.put("/gate", async (c) => c.json(await settings.saveGate(await readBody(c, Gate))));
  api.get("/info-bar", async (c) => c.json(await infoBar.settings()));
  api.put("/info-bar", async (c) => c.json(await infoBar.save(await readBody(c, InfoBarInput))));
  api.put("/features", async (c) => {
    const { feature, on } = await readBody(c, Switch);
    const features = await settings.switch(feature, on);
    if (on) helper.wake();
    if (on) void calendar.prepare();
    return c.json(features);
  });
  api.get("/hooks", async (c) => c.json({ hooks: await webhooks.list() }));
  api.post("/hooks", async (c) => c.json(await webhooks.create(await readBody(c, NewHook)), 201));
  api.delete("/hooks/:id", async (c) => {
    await webhooks.delete(id(c.req.param("id")));
    return c.body(null, 204);
  });
  api.get("/responses/next", async (c) => {
    const { wait, source } = readQuery(c, ResponseQuery);
    return c.json({ response: await responses.next(source, wait * 1000, c.req.raw.signal) });
  });
  api.get("/todos", async (c) => c.json({ todos: await todo.todos() }));
  api.post("/todos", async (c) => c.json({ todos: await todo.todos(await readBody(c, TodoChange)) }));
  api.get("/helper", async (c) => c.json(await helper.status()));
  api.get("/log", async (c) => c.json({ entries: await readLog(turns, readQuery(c, LogQuery)) }));

  api.post("/photos", async (c) => c.json(await photos.add(await readBody(c, NewPhoto)), 201));
  api.get("/photos/latest", async (c) => c.json(await photos.get(null)));
  api.get("/photos/:id", async (c) => c.json(await photos.get(id(c.req.param("id")))));
  api.delete("/photos/:id", async (c) => {
    await photos.delete(id(c.req.param("id")));
    return c.body(null, 204);
  });

  // The simulator: the web app plays the glasses, or a service that calls a webhook. The log marks these.
  api.get("/drill/next", async (c) => {
    const { wait } = readQuery(c, WaitQuery);
    const card = await screen.next(wait * 1000, c.req.raw.signal);
    return card ? c.json({ card }) : c.body(null, 204);
  });
  api.post("/drill/events", (c) => takeEvent(c, true));
  api.post("/drill/glance", async (c) => c.json(await screen.glance(await readBody(c, GlanceRequest), true)));
  api.post("/drill/info-bar", async (c) => c.json(await infoBar.now((await readBody(c, InfoBarRequest)).battery)));
  api.get("/drill/remote", async (c) => {
    const { wait, after } = readQuery(c, RemoteQuery);
    return c.json({ press: await remote.next(after, wait * 1000, c.req.raw.signal) });
  });
  api.post("/drill/hooks/:id", async (c) => {
    const hook = await webhooks.find(id(c.req.param("id")), null);
    return c.json(await webhooks.receive(hook, await readJson(c), true), 202);
  });

  const offIn = () => ({ off_in_s: idle ? idle.secondsLeft() : null });
  api.get("/status", async (c) => c.json({ ...(await settings.status()), ...offIn() }));
  api.post("/active", (c) => {
    idle?.used();
    return c.json(offIn());
  });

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
  app.post("/hooks/:id/:secret", async (c) => {
    const hook = await webhooks.find(id(c.req.param("id")), c.req.param("secret"));
    const card = await webhooks.receive(hook, await readJson(c));
    return c.json({ id: card.id, status: card.status }, 202);
  });

  app.notFound((c) => c.json({ error: "There is nothing at this address." }, 404));
  app.onError((error, c) => {
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
    // No path here: a webhook's path holds its secret.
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
