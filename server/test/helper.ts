import { randomUUID } from "node:crypto";
import { after } from "node:test";
import type { Card, Response, ScreenCard, Todo } from "../../shared/contract.ts";
import { createApp } from "../src/app.ts";
import { openDatabase } from "../src/db.ts";
import type { Login } from "../src/icloud.ts";

export const API = "api-token";
export const DEVICE = "device-token";
export const REMOTE = "remote-token";
export const KEY = "deepseek-key";
export const WEB = "https://web.example";

// One database per test file
const db = openDatabase(":memory:");
after(() => db.close());

/** Keys, and a pretend internet to use them on. */
export interface Outside {
  icloud?: Login;
  deepseekKey?: string;
  tavilyKey?: string;
  fetch: typeof fetch;
}

/** A fresh app with an empty database and a clock that only moves when told to. */
export async function setup(start = "2026-01-15T12:00:00Z", { fetch, ...keys }: Partial<Outside> = {}) {
  await db.query("delete from cards");
  await db.query("delete from log");
  await db.query("delete from responses");
  await db.query("delete from todos");
  await db.query("delete from usage");
  await db.query("delete from device_events");
  await db.query("update state set info_bar = null, features = null, last_seen_at = null, battery = null");
  let now = new Date(start).getTime();
  const app = createApp({
    db,
    config: { apiToken: API, deviceToken: DEVICE, remoteToken: REMOTE, webOrigins: [WEB], ...keys },
    clock: () => new Date(now),
    fetch,
  });

  const call = (token: string) => async (method: string, path: string, body?: unknown) => {
    const response = await app.request(path, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const api = call(API);
  const device = call(DEVICE);
  const remote = call(REMOTE);

  return {
    app,
    db,
    api,
    device,
    remote,
    pass: (ms: number) => void (now += ms),
    card: async (fields: object = {}): Promise<Card> =>
      (await api("POST", "/v1/cards", { text: "Hello", source: "test", ...fields })).body,
    ask: async (fields: object = {}): Promise<Card> =>
      (await api("POST", "/v1/cards", { text: "Ship it?", options: ["Yes", "No"], source: "test", ...fields })).body,
    /** As if this many cards had lit up just now. */
    litAlready: (count: number) =>
      db.query(
        `insert into cards (id, module, source, text, options, confirm, urgency, status, gate_reason, created_at, lit)
         select printf('00000000-0000-4000-8000-%012d', value), 'agents', 's', 'x', '[]', 0, 'high', 'delivered', 'now', $2, 1 from json_each($1)`,
        [JSON.stringify([...Array(count).keys()]), new Date(now).toISOString()],
      ),
    read: async (id: string): Promise<Card> => (await api("GET", `/v1/cards/${id}`)).body,
    next: async (): Promise<ScreenCard | undefined> => (await device("GET", "/v1/device/next")).body?.card,
    event: async (fields: object) => device("POST", "/v1/device/events", { event_id: randomUUID(), ...fields }),
    glance: async (event_id: string = randomUUID(), seen: string[] = []) => (await device("POST", "/v1/device/glance", { event_id, seen })).body.card as ScreenCard | null,
    say: async (text: string, fields: object = {}) => device("POST", "/v1/device/events", { event_id: randomUUID(), type: "said", text, ...fields }),
    /** What an agent gets of what the wearer chose and said. */
    heard: async (source = "agent", wait = 0): Promise<Response | null> => (await api("GET", `/v1/responses/next?source=${source}&wait=${wait}`)).body.response,
    flip: (feature: string, on: boolean) => api("PUT", "/v1/features", { feature, on }),
    todos: async (change?: object) => (await api(change ? "POST" : "GET", "/v1/todos", change)).body.todos as Todo[],
  };
}

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
