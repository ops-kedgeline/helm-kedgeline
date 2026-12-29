import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { requireToken } from "./auth.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db.ts";
import { createHelper } from "./helper.ts";
import type { Idle } from "./idle.ts";
import { Answer, Event, Gate, GlanceRequest, ListQuery, LogQuery, NewAsk, NewCard, NewHook, NewPhoto, Switch, TodoChange, WaitQuery, InfoBarInput, InfoBarRequest } from "./input.ts";
import { check, readBody, readJson, readQuery, storable } from "./input.ts";
import { InfoBar } from "./info-bar.ts";
import { createStore } from "./store.ts";
import { Turns, readFeatures } from "./turns.ts";
import { HELPER_TOKENS_A_DAY, type Helper } from "../../shared/contract.ts";

const MAX_BODY = 256 * 1024;

export interface AppOptions {
  db: Db;
  config: Config;
  clock: () => Date;
  /** Set when the server turns itself off while nobody uses the web app. */
  idle?: Idle;
  /** Makes Helm's own agent, when there is a key for it. Tests bring a pretend one. */
  makeHelper?: typeof createHelper;
}

/** The whole HTTP API, without opening a port. */
export function createApp({ db, config, clock, idle, makeHelper = createHelper }: AppOptions): Hono {
  const key = config.deepseekKey;
  const turns = new Turns(db, clock);
  const store = createStore(turns, Boolean(key));
  const infoBar = new InfoBar(turns);
  const { claim, used, addUsage } = store;
  const helper = key
    ? makeHelper({
        key,
        store: {
          claim,
          used,
          addUsage,
          say: (text) => store.createCard(check(NewCard, { text: storable(text), source: "Helm", urgency: "high" }, 422)),
          todos: (change) => store.todos(check(TodoChange, change, 422)),
          todosOn: async () => (await readFeatures(db)).todo,
        },
      })
    : undefined;
  helper?.wake(); // something may have been said before the server stopped

  const takeEvent = async (c: Context, drill: boolean) => {
    const event = await readBody(c, Event);
    const reply = await store.event(event, drill);
    if (event.type === "message") helper?.wake();
    return c.json(reply);
  };

  const device = new Hono();
  device.use(requireToken(config.deviceToken));
  device.get("/next", async (c) => {
    const { wait } = readQuery(c, WaitQuery);
    const card = await store.next(wait * 1000, c.req.raw.signal);
    return card ? c.json({ card }) : c.body(null, 204);
  });
  device.post("/events", (c) => takeEvent(c, false));
  device.post("/glance", async (c) => c.json(await store.glance(await readBody(c, GlanceRequest))));
  device.post("/info-bar", async (c) => c.json(await infoBar.now((await readBody(c, InfoBarRequest)).battery)));
  device.all("*", (c) => c.notFound()); // so that unknown device paths never reach the API token below

  const api = new Hono();
  api.use(requireToken(config.apiToken));
  api.post("/cards", async (c) => {
    const { card, created } = await store.createCard(await readBody(c, NewCard));
    return c.json(card, created ? 201 : 200);
  });
  api.post("/asks", async (c) => {
    const { card, created } = await store.createAsk(await readBody(c, NewAsk));
    return c.json(card, created ? 201 : 200);
  });
  api.get("/cards", async (c) => c.json({ cards: await store.list(readQuery(c, ListQuery)) }));
  api.get("/cards/:id", async (c) => {
    const { wait } = readQuery(c, WaitQuery);
    return c.json(await store.get(id(c.req.param("id")), wait * 1000, c.req.raw.signal));
  });
  api.post("/cards/:id/answer", async (c) => {
    const { option } = await readBody(c, Answer);
    return c.json(await store.answer(id(c.req.param("id")), option));
  });
  api.post("/cards/:id/dismiss", async (c) => c.json(await store.dismiss(id(c.req.param("id")))));
  api.get("/gate", async (c) => c.json(await store.gate()));
  api.put("/gate", async (c) => c.json(await store.setGate(await readBody(c, Gate))));
  api.get("/info-bar", async (c) => c.json(await infoBar.settings()));
  api.put("/info-bar", async (c) => c.json(await infoBar.save(await readBody(c, InfoBarInput))));
  api.put("/features", async (c) => {
    const { feature, on } = await readBody(c, Switch);
    const features = await store.setFeature(feature, on);
    if (on) helper?.wake();
    return c.json(features);
  });
  api.get("/hooks", async (c) => c.json({ hooks: await store.hooks() }));
  api.post("/hooks", async (c) => c.json(await store.createHook(await readBody(c, NewHook)), 201));
  api.delete("/hooks/:id", async (c) => {
    await store.deleteHook(id(c.req.param("id")));
    return c.body(null, 204);
  });
  api.get("/messages/next", async (c) => {
    const { wait } = readQuery(c, WaitQuery);
    return c.json({ message: await store.nextMessage(wait * 1000, c.req.raw.signal) });
  });
  api.get("/todos", async (c) => c.json({ todos: await store.todos() }));
  api.post("/todos", async (c) => c.json({ todos: await store.todos(await readBody(c, TodoChange)) }));
  api.get("/helper", async (c) => {
    const on = (await store.status()).features.helper;
    const balance = helper && on ? await helper.balance() : null; // off = nothing is sent to DeepSeek
    return c.json({ ready: Boolean(helper), on, limit: HELPER_TOKENS_A_DAY, ...(await used()), balance } satisfies Helper);
  });
  api.get("/log", async (c) => c.json({ entries: await store.log(readQuery(c, LogQuery)) }));

  api.post("/photos", async (c) => c.json(await store.addPhoto(await readBody(c, NewPhoto)), 201));
  api.get("/photos/latest", async (c) => c.json(await store.photo(null)));
  api.get("/photos/:id", async (c) => c.json(await store.photo(id(c.req.param("id")))));
  api.delete("/photos/:id", async (c) => {
    await store.deletePhoto(id(c.req.param("id")));
    return c.body(null, 204);
  });

  // The simulator: the web app plays the glasses, or a service that calls a webhook. The log marks these.
  api.get("/drill/next", async (c) => {
    const { wait } = readQuery(c, WaitQuery);
    const card = await store.next(wait * 1000, c.req.raw.signal);
    return card ? c.json({ card }) : c.body(null, 204);
  });
  api.post("/drill/events", (c) => takeEvent(c, true));
  api.post("/drill/glance", async (c) => c.json(await store.glance(await readBody(c, GlanceRequest), true)));
  api.post("/drill/info-bar", async (c) => c.json(await infoBar.now((await readBody(c, InfoBarRequest)).battery)));
  api.post("/drill/hooks/:id", async (c) => {
    const hook = await store.findHook(id(c.req.param("id")), null);
    return c.json(await store.hookCard(hook, await readJson(c), true), 202);
  });

  const offIn = () => ({ off_in_s: idle ? idle.secondsLeft() : null });
  api.get("/status", async (c) => c.json({ ...(await store.status()), ...offIn() }));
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
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.route("/v1/device", device);
  app.route("/v1", api);
  app.post("/hooks/:id/:secret", async (c) => {
    const hook = await store.findHook(id(c.req.param("id")), c.req.param("secret"));
    const card = await store.hookCard(hook, await readJson(c));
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

/** IDs are UUIDs. Anything else cannot exist, and may hold characters that Postgres refuses. */
function id(value: string): string {
  if (!/^[0-9a-f-]{36}$/.test(value)) throw new HTTPException(404, { message: "There is nothing with this ID." });
  return value;
}
