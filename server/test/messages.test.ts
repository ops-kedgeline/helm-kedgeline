import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { SECOND, setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const heard = async (t: T, wait = 0) => (await t.api("GET", `/v1/messages/next?wait=${wait}`)).body.message;

test("an agent hears each message once, oldest first, with what it replies to", async () => {
  const t = await setup();
  const card = await t.card({ text: "Build failed", body: "Test 12", source: "ci" });
  const event_id = randomUUID();
  for (let i = 0; i < 2; i++) await t.event({ type: "message", text: " Try it again ", card_id: card.id, event_id }); // a retry
  t.pass(SECOND);
  assert.equal((await t.api("POST", "/v1/drill/events", { type: "message", text: "Helm, what is next today?", event_id: randomUUID() })).status, 200);
  const first = await heard(t);
  assert.deepEqual([first.text, first.created_at], ["Try it again", "2026-01-15T12:00:00.000Z"]);
  assert.deepEqual(first.reply_to, { id: card.id, kind: "info", text: "Build failed", body: "Test 12", source: "ci" });
  const second = await heard(t);
  assert.deepEqual([second.text, second.reply_to, second.todo], ["what is next today?", null, null]);
  assert.equal(await heard(t), null);
  const { entries } = (await t.api("GET", "/v1/log")).body;
  assert.deepEqual(entries.slice(0, 2).map((e: any) => [e.what, e.note, e.card?.id ?? null, e.drill]), [
    ["said", "what is next today?", null, true],
    ["said", "Try it again", card.id, false],
  ]);
});

test("a message reaches an agent that is listening, and only one of two", async () => {
  const t = await setup();
  const waiting = [heard(t, 5), heard(t, 1)];
  await new Promise((resolve) => setTimeout(resolve, 50));
  await t.event({ type: "message", text: "helm Hello" });
  const got = (await Promise.all(waiting)).filter(Boolean);
  assert.deepEqual(got.map((message) => message.text), ["Hello"]);
});

test("refuses empty, long and misplaced messages, and all of them while agents are switched off", async () => {
  const t = await setup();
  assert.equal((await t.event({ type: "message", text: "  " })).status, 422);
  assert.equal((await t.event({ type: "message", text: "a".repeat(501) })).status, 422);
  assert.equal((await t.event({ type: "message", text: "Hi", card_id: "nope" })).status, 404);
  assert.equal((await t.device("GET", "/v1/messages/next")).status, 401);
  await t.api("PUT", "/v1/features", { feature: "agents", on: false });
  const refused = await t.event({ type: "message", text: "Hi" });
  assert.deepEqual([refused.status, refused.body.error], [403, "Agents and to-dos are switched off in Helm."]);
  assert.equal((await t.api("GET", "/v1/messages/next")).status, 403);
  assert.equal((await t.device("POST", "/v1/device/info-bar", {})).body.talk, false);
});
