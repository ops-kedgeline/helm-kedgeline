import { randomUUID } from "node:crypto";
import { after } from "node:test";
import pg from "pg";
import type { Card, Response, ScreenCard, Todo } from "../../shared/contract.ts";
import { createApp, type AppOptions } from "../src/app.ts";
import { openDatabase } from "../src/db.ts";
import type { Login } from "../src/icloud.ts";

export const API = "api-token";
export const DEVICE = "device-token";
export const KEY = "deepseek-key";
export const WEB = "https://web.example";

/** One database per test file: PGlite in memory, or a throwaway schema on TEST_DATABASE_URL. */
async function testDatabase() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) return openDatabase({ dir: "memory://" });
  const schema = `helm_test_${randomUUID().replaceAll("-", "")}`;
  const admin = async (statement: string) => {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    await client.query(statement).finally(() => client.end());
  };
  await admin(`create schema ${schema}`);
  const scoped = new URL(url);
  scoped.searchParams.set("options", `-c search_path=${schema}`);
  const db = await openDatabase({ url: scoped.href });
  return { ...db, close: () => db.close().then(() => admin(`drop schema ${schema} cascade`)) };
}

const db = await testDatabase();
after(() => db.close());

/** A fresh app with an empty database and a clock that only moves when told to. `makeHelper` comes with a key. */
export async function setup(start = "2026-01-15T12:00:00Z", makeHelper?: AppOptions["makeHelper"], calendar?: { icloud: Login; fetch: typeof fetch }) {
  await db.query("delete from cards");
  await db.query("delete from hooks");
  await db.query("delete from log");
  await db.query("delete from photos");
  await db.query("delete from responses");
  await db.query("delete from todos");
  await db.query("delete from usage");
  await db.query("delete from device_events");
  await db.query(
    `update state set gate = '{"rules": [], "quiet": null, "max_now_per_hour": 12}', info_bar = null, features = null, last_seen_at = null, battery = null`,
  );
  let now = new Date(start).getTime();
  const app = createApp({
    db,
    config: { apiToken: API, deviceToken: DEVICE, webOrigins: [WEB], deepseekKey: makeHelper && KEY, icloud: calendar?.icloud },
    clock: () => new Date(now),
    makeHelper,
    fetch: calendar?.fetch,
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

  return {
    app,
    db,
    api,
    device,
    pass: (ms: number) => void (now += ms),
    card: async (fields: object = {}): Promise<Card> =>
      (await api("POST", "/v1/cards", { text: "Hello", source: "test", ...fields })).body,
    ask: async (fields: object = {}): Promise<Card> =>
      (await api("POST", "/v1/cards", { text: "Ship it?", options: ["Yes", "No"], source: "test", ...fields })).body,
    read: async (id: string): Promise<Card> => (await api("GET", `/v1/cards/${id}`)).body,
    next: async (): Promise<ScreenCard | undefined> => (await device("GET", "/v1/device/next")).body?.card,
    event: async (fields: object) => device("POST", "/v1/device/events", { event_id: randomUUID(), ...fields }),
    glance: async (event_id: string = randomUUID(), seen: string[] = []) => (await device("POST", "/v1/device/glance", { event_id, seen })).body.card as ScreenCard | null,
    say: async (text: string, fields: object = {}) => device("POST", "/v1/device/events", { event_id: randomUUID(), type: "said", text, ...fields }),
    /** What an agent gets of what the wearer chose and said. */
    heard: async (source = "agent", wait = 0): Promise<Response | null> => (await api("GET", `/v1/responses/next?source=${source}&wait=${wait}`)).body.response,
    flip: (feature: string, on: boolean) => api("PUT", "/v1/features", { feature, on }),
    todos: async (change?: object) => (await api(change ? "POST" : "GET", "/v1/todos", change)).body.todos as Todo[],
    gate: (fields: object) => api("PUT", "/v1/gate", { rules: [], quiet: null, max_now_per_hour: 12, ...fields }),
  };
}

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
