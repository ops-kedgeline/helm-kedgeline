import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { Changes } from "../src/changes.ts";
import { loadConfig } from "../src/config.ts";
import { API, DEVICE, setup } from "./helper.ts";
import { FEATURES } from "../../shared/contract.ts";

test("an ask from start to answer", async () => {
  const t = await setup();
  const ask = await t.ask({ confirm: true });
  assert.equal(ask.status, "queued");
  assert.equal((await t.next())?.id, ask.id);
  assert.equal((await t.next())?.id, ask.id, "next does not change it");

  await t.event({ type: "delivered", card_id: ask.id, battery: 81 });
  assert.equal(await t.next(), undefined);
  assert.equal((await t.read(ask.id)).status, "delivered");

  assert.equal((await t.event({ type: "timeout", card_id: ask.id })).body.applied, true);
  const held = await t.read(ask.id);
  assert.deepEqual([held.status, held.gate_reason], ["held", "held: not answered in time on the glasses"]);
  assert.equal(await t.next(), undefined, "never lights up by itself again");

  assert.equal((await t.glance()).card.id, ask.id);
  await t.event({ type: "delivered", card_id: ask.id });
  await t.event({ type: "later", card_id: ask.id });
  assert.equal((await t.glance()).card.id, ask.id);
  assert.equal((await t.event({ type: "answer", card_id: ask.id, option: 1 })).body.applied, true);

  const done = await t.read(ask.id);
  assert.deepEqual([done.status, done.answer, done.answered_via], ["answered", 1, "glasses"]);
  assert.deepEqual([done.delivered_at, done.answered_at], ["2026-01-15T12:00:00.000Z", "2026-01-15T12:00:00.000Z"]);
  assert.equal((await t.event({ type: "timeout", card_id: ask.id })).body.applied, false);
  assert.equal((await t.read(ask.id)).status, "answered");
});

test("next: asks first, then high, then oldest", async () => {
  const t = await setup();
  await t.gate({ rules: [{ action: "now" }] });
  await t.card({ text: "4 old" });
  await t.card({ text: "5 newer" });
  await t.card({ text: "3 high", urgency: "high" });
  await t.ask({ question: "2 ask" });
  await t.ask({ question: "1 high ask", urgency: "high" });
  const order = [];
  for (let card = await t.next(); card; card = await t.next()) {
    order.push(card.text[0]);
    await t.event({ type: "delivered", card_id: card.id });
  }
  assert.equal(order.join(""), "12345");
});

test("glance: one at a time, open questions first, then held cards by urgency and age", async () => {
  const t = await setup();
  await t.gate({ rules: [{ urgency: "high", action: "hold" }] });
  const infos = [];
  for (const [text, urgency] of [["old", "normal"], ["urgent", "high"], ["new", "low"]]) infos.push(await t.card({ text, urgency }));
  const asks = [];
  for (const question of ["First?", "Second?"]) {
    const ask = await t.ask({ question });
    asks.push(ask.id);
    await t.event({ type: "timeout", card_id: ask.id });
  }
  const seen: string[] = [];
  const texts = [];
  for (let found = await t.glance(undefined, seen); found.kind === "card"; found = await t.glance(undefined, seen)) {
    texts.push(found.card.text);
    if (found.card.kind === "ask") seen.push(found.card.id);
    else assert.equal(found.card.status, "delivered");
  }
  assert.deepEqual(texts, ["First?", "Second?", "urgent", "new", "old"]);
  assert.equal((await t.read(infos[0].id)).status, "delivered");
  assert.equal((await t.glance()).card.id, asks[0], "a question still waits at the next look");
});

test("a glance repeated at the same moment has one result", async () => {
  const t = await setup();
  await t.card();
  const glances = await Promise.all(Array.from({ length: 10 }, () => t.glance("same")));
  for (const glance of glances) assert.deepEqual(glance, glances[0]);
  assert.equal(glances[0].card.text, "Hello");
});

test("a repeated event does nothing", async () => {
  const t = await setup();
  const ask = await t.ask();
  const event = { event_id: "e1", type: "timeout", card_id: ask.id };
  const results = await Promise.all(Array.from({ length: 10 }, () => t.event(event)));
  assert.equal(results.filter((r) => r.body.applied).length, 1);
  await t.event({ type: "delivered", card_id: ask.id });
  assert.equal((await t.event(event)).body.applied, false);
  assert.equal((await t.read(ask.id)).status, "delivered");
});

test("events that make no sense are refused, and closed cards ignore events", async () => {
  const t = await setup();
  const ask = await t.ask();
  const info = await t.card();
  assert.equal((await t.event({ type: "answer", card_id: ask.id, option: 5 })).status, 422);
  assert.equal((await t.event({ type: "later", card_id: info.id })).status, 422);
  assert.equal((await t.event({ type: "delivered", card_id: "nope" })).status, 404);
  assert.equal((await t.event({ type: "surprise" })).status, 422);
  assert.equal((await t.event({ type: "delivered", card_id: info.id })).body.applied, true);
  assert.equal((await t.event({ type: "delivered", card_id: info.id })).body.applied, false);
});

test("status: battery, last seen and counts", async () => {
  const t = await setup();
  assert.deepEqual((await t.api("GET", "/v1/status")).body, {
    device: { last_seen_at: null, battery: null },
    counts: { queued: 0, held: 0, open_asks: 0 },
    now_last_hour: 0,
    features: FEATURES,
    controls: { press: "next", hold: "speak", double_press: "back", tap: "none", double_tap: "none", triple_tap: "none" },
    off_in_s: null,
  });
  const ask = await t.ask();
  await t.ask();
  await t.card();
  await t.event({ type: "status", battery: 64 });
  await t.event({ type: "delivered", card_id: ask.id });
  assert.deepEqual((await t.api("GET", "/v1/status")).body, {
    device: { last_seen_at: "2026-01-15T12:00:00.000Z", battery: 64 },
    counts: { queued: 1, held: 1, open_asks: 2 },
    now_last_hour: 2,
    features: FEATURES,
    controls: { press: "next", hold: "speak", double_press: "back", tap: "none", double_tap: "none", triple_tap: "none" },
    off_in_s: null,
  });
});

test("long polls wake up when something happens", async () => {
  const t = await setup();
  const next = t.device("GET", "/v1/device/next?wait=25");
  await sleep(50);
  const ask = await t.ask();
  assert.equal((await next).body.card.id, ask.id);

  const answered = t.api("GET", `/v1/cards/${ask.id}?wait=25`);
  await sleep(50);
  await t.event({ type: "answer", card_id: ask.id, option: 0 });
  assert.equal((await answered).body.status, "answered");
  assert.equal((await t.api("GET", `/v1/cards/${ask.id}?wait=25`)).body.status, "answered", "closed: no wait");
  assert.equal((await t.api("GET", `/v1/cards/${ask.id}?wait=26`)).status, 400);

  const started = performance.now();
  const open = await t.ask();
  assert.equal((await t.api("GET", `/v1/cards/${open.id}?wait=1`)).body.status, "queued");
  assert.ok(performance.now() - started > 900);
});

test("an idle long poll leaves the database alone", async () => {
  const t = await setup();
  assert.equal(await t.next(), undefined);
  let queries = 0;
  const { transaction, query } = t.db;
  t.db.transaction = (work) => (queries++, transaction.call(t.db, work) as never);
  t.db.query = (...args) => (queries++, query.apply(t.db, args) as never);
  try {
    assert.equal((await t.device("GET", "/v1/device/next?wait=1")).status, 204);
    assert.equal(queries, 0);
  } finally {
    Object.assign(t.db, { transaction, query });
  }
});

test("a client that hangs up stops waiting", async () => {
  const t = await setup();
  const ask = await t.ask();
  await t.event({ type: "delivered", card_id: ask.id });
  const signals: AbortSignal[] = [];
  const server = serve({ port: 0, hostname: "127.0.0.1", fetch: (r) => (signals.push(r.signal), t.app.fetch(r)) });
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    for (const [path, token] of [["/v1/device/next", DEVICE], [`/v1/cards/${ask.id}`, API]]) {
      const client = new AbortController();
      const headers = { authorization: `Bearer ${token}` };
      const request = fetch(`${base}${path}?wait=25`, { headers, signal: client.signal });
      await sleep(150);
      client.abort();
      await assert.rejects(request);
      await sleep(100);
      assert.equal(signals.at(-1)?.aborted, true, path);
    }
  } finally {
    server.close();
  }

  const changes = new Changes();
  const client = new AbortController();
  const waiting = changes.after(0, 25_000, client.signal);
  assert.equal(changes.waiting, 1);
  client.abort();
  await waiting;
  assert.equal(changes.waiting, 0);
});

test("the server refuses to start without two different tokens", () => {
  assert.throws(() => loadConfig({}));
  assert.throws(() => loadConfig({ API_TOKEN: "a" }));
  assert.throws(() => loadConfig({ API_TOKEN: "a", DEVICE_TOKEN: "a" }), /different/);
  assert.equal(loadConfig({ API_TOKEN: "a", DEVICE_TOKEN: "b" }).dev, false);
  assert.throws(() => loadConfig({ HELM_DEV: "yes" }));
  const dev = loadConfig({ HELM_DEV: "1" });
  assert.deepEqual([dev.apiToken, dev.deviceToken, dev.port], ["dev-api", "dev-device", 8787]);
});
