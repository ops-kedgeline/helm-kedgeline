// How the server and Helm's own agent work together. What the agent itself does: helper-agent.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { HELPER_TOKENS_A_DAY } from "../../shared/contract.ts";
import { createApp } from "../src/app.ts";
import { createHelper, type HelperStore } from "../src/helper.ts";
import { API, DEVICE, HOUR, KEY, setup, WEB } from "./helper.ts";

/** The app with a pretend agent that only counts how often it was woken. */
async function withAgent(start?: string) {
  let store!: HelperStore;
  let wakes = 0;
  const t = await setup(start, (options) => {
    assert.equal(options.key, KEY);
    store = options.store;
    return { wake: () => void wakes++, idle: async () => {}, balance: async () => "4.98 USD" };
  });
  return { ...t, store, wakes: () => wakes };
}
const helper = async (t: Pick<Awaited<ReturnType<typeof setup>>, "api">) => (await t.api("GET", "/v1/helper")).body;

test("without a key it is off, says so, and cannot be switched on", async () => {
  const t = await setup();
  const { status, body } = await t.flip("helper", true);
  assert.deepEqual([status, body.error], [409, "Helm's own agent needs a DeepSeek key in the server's settings first."]);
  assert.equal((await t.flip("helper", false)).body.helper, false);
  await t.db.query(`update state set features = '{"helper": true}'`); // switched on while there still was a key
  assert.equal((await t.api("GET", "/v1/status")).body.features.helper, false);
  assert.deepEqual(await helper(t), {
    ready: false, on: false, limit: HELPER_TOKENS_A_DAY, today: { calls: 0, tokens: 0 },
    month: { calls: 0, input: 0, cached: 0, output: 0 }, balance: null,
  });
  await t.say("helm hi");
  assert.equal((await t.heard())!.text, "hi", "other agents still hear the wearer");
  assert.equal((await t.device("GET", "/v1/helper")).status, 401);
});

test("while it is on it gets the messages, and other agents get nothing", async () => {
  const t = await withAgent();
  await t.say("helm one");
  assert.equal(await t.store.claim(), null, "it starts off");
  assert.deepEqual([(await helper(t)).on, (await helper(t)).balance], [false, null], "off = DeepSeek is not even asked for the balance");
  await t.flip("helper", true);
  assert.deepEqual([(await helper(t)).ready, (await helper(t)).on, (await helper(t)).balance], [true, true, "4.98 USD"]);
  assert.equal(await t.heard(), null);
  await t.flip("agents", false);
  assert.equal(await t.store.claim(), null, "agents are off, so it is too");
  await t.flip("agents", true);
  assert.equal((await t.store.claim())?.text, "one");
  assert.equal(await t.store.claim(), null, "each one once");
  await t.say("helm two");
  const waiting = t.heard("agent", 5);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await t.flip("helper", false);
  assert.equal((await waiting)!.text, "two", "switching it off wakes the agents that wait");
});

test("leaves what was said over 10 minutes ago to other agents", async () => {
  const t = await withAgent();
  await t.say("helm old");
  t.pass(HOUR / 6 + 1000);
  await t.say("helm new");
  await t.flip("helper", true);
  assert.equal((await t.store.claim())?.text, "new");
  assert.equal(await t.store.claim(), null);
  await t.flip("helper", false);
  assert.equal((await t.heard())!.text, "old");
});

test("is woken at the start, by a message, and by a switch, but not by other events", async () => {
  const t = await withAgent();
  assert.equal(t.wakes(), 1);
  await t.flip("helper", true);
  assert.equal(t.wakes(), 2);
  await t.say("helm hi");
  assert.equal(t.wakes(), 3);
  await t.api("POST", "/v1/drill/events", { event_id: "d", type: "said", text: "helm hi" });
  assert.equal(t.wakes(), 4);
  await t.event({ type: "status", battery: 50 });
  assert.equal((await t.say(" ")).status, 422);
  await t.flip("helper", false);
  assert.equal(t.wakes(), 4);
});

test("its cards and to-dos follow the same rules as everyone's", async () => {
  const t = await withAgent();
  await t.store.say("It is\0 late \ud800" + " word".repeat(120));
  const card = await t.read((await t.next())!.id!);
  assert.equal(card.module, "helper");
  assert.deepEqual([card.source, card.urgency, card.status], ["Helm", "high", "queued"]);
  assert.ok(card.body!.startsWith("It is late"));
  assert.equal(await t.store.todosOn(), false);
  await assert.rejects(async () => t.store.todos({ add: ["Milk"] }), /switched off/);
  await t.flip("todo", true);
  assert.equal(await t.store.todosOn(), true);
  const [milk] = await t.store.todos({ add: ["Milk"] });
  assert.equal(milk.text, "Milk");
  await assert.rejects(async () => t.store.todos({ add: ["a".repeat(61)], remove: [milk.id] }), /at most 60 characters/);
  assert.deepEqual(await t.store.todos({ remove: [milk.id] }), []);
});

test("counts tokens for the day and the month in UTC", async () => {
  const t = await withAgent("2026-01-30T23:00:00Z");
  await t.store.addUsage({ input: 100, cached: 60, output: 10 });
  await Promise.all([1, 2].map(() => t.store.addUsage({ input: 200, cached: 0, output: 20 })));
  assert.deepEqual(await t.store.used(), { today: { calls: 3, tokens: 550 }, month: { calls: 3, input: 500, cached: 60, output: 50 } });
  t.pass(2 * HOUR); // the 31st
  await t.store.addUsage({ input: 1, cached: 0, output: 1 });
  const { today, month } = await helper(t);
  assert.deepEqual([today, month], [{ calls: 1, tokens: 2 }, { calls: 4, input: 501, cached: 60, output: 51 }]);
  t.pass(24 * HOUR); // February
  assert.deepEqual(await t.store.used(), { today: { calls: 0, tokens: 0 }, month: { calls: 0, input: 0, cached: 0, output: 0 } });
});

test("the real one, from a word on the glasses to the card, without the key in any reply", async () => {
  let asked = 0;
  let agent!: ReturnType<typeof createHelper>;
  const reply = {
    choices: [{ finish_reason: "stop", message: { content: '{"say": "Added tea", "add": ["Tea"], "done": [1]}' } }],
    usage: { prompt_tokens: 300, prompt_cache_hit_tokens: 200, completion_tokens: 20 },
  };
  const t = await setup(undefined, (options) => (agent = createHelper({ ...options, fetch: async () => (asked++, Response.json(reply)) })));
  await t.flip("todo", true);
  await t.flip("helper", true);
  await agent.idle();
  const [milk] = await t.todos({ add: ["Milk"] });
  assert.equal(milk.text, "Milk");
  const { card } = (await t.say("todo")).body;
  for (let i = 0; i < 2; i++) await t.say("add tea, this is done", { event_id: "e", card_id: card.id }); // a retry
  await agent.idle();
  assert.equal(asked, 1, "one request for one message");
  assert.deepEqual((await t.next())?.pages, ["Added tea"]);
  assert.deepEqual((await t.todos()).map(({ text }) => text), ["Tea"]);
  assert.deepEqual((await helper(t)).today, { calls: 1, tokens: 320 });
  for (const path of ["helper", "status", "log"]) assert.ok(!JSON.stringify((await t.api("GET", `/v1/${path}`)).body).includes(KEY), path);
});

test("a message from before the server stopped is answered at the start", async () => {
  const { db, flip, say } = await withAgent();
  await flip("helper", true);
  await say("helm hi");
  let claimed: ReturnType<HelperStore["claim"]> | undefined;
  createApp({
    db,
    config: { apiToken: API, deviceToken: DEVICE, webOrigins: [WEB], deepseekKey: KEY },
    clock: () => new Date("2026-01-15T12:05:00Z"), // 5 minutes later
    makeHelper: ({ store }) => ({ wake: () => void (claimed = store.claim()), idle: async () => {}, balance: async () => null }),
  });
  assert.equal((await claimed)?.text, "hi");
});

test("the conversation with it goes on from its cards, and from those of a webhook", async () => {
  const t = await withAgent();
  await t.flip("helper", true);
  const { path } = (await t.api("POST", "/v1/hooks", { name: "ci" })).body;
  const hook = (await (await t.app.request(path, { method: "POST", body: '{"text": "Build failed"}' })).json()) as { id: string };
  await t.store.say("Added tea");
  for (const card_id of [(await t.next())!.id!, hook.id]) await t.say("Why?", { card_id });
  assert.deepEqual([(await t.store.claim())!.card!.text, (await t.store.claim())!.card!.text], ["Added tea", "Build failed"]);
  await t.say("Why?", { card_id: (await t.card({ source: "ci-agent" })).id });
  assert.equal(await t.store.claim(), null, "what is about another agent's card is that agent's");
  assert.equal((await t.heard("ci-agent"))!.text, "Why?");
});
