// What the wearer says about the to-do list: one request to a made-up DeepSeek, and then a card with what it did.
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { type ScreenCard, TOKENS_A_DAY } from "../../shared/contract.ts";
import { createDeepSeek } from "../src/deepseek.ts";
import { createTodoAgent } from "../src/todo-agent.ts";
import { Turns } from "../src/turns.ts";
import { Usage } from "../src/usage.ts";
import { HOUR, KEY, setup as start } from "./helper.ts";

const errors = mock.method(console, "error", () => {});
const logged = () => errors.mock.calls.map((call) => call.arguments.join(" "));
beforeEach(() => errors.mock.resetCalls());

const LIST = ["milk", "eggs", "call Ann"].map((text, i) => ({ id: `id${i + 1}`, text }));
const raw = (content: string | null, finish_reason = "stop") => () =>
  Response.json({ choices: [{ finish_reason, message: { role: "assistant", content } }], usage: { prompt_tokens: 230, prompt_cache_hit_tokens: 128, completion_tokens: 20 } });
const reply = (content: unknown) => raw(JSON.stringify(content));
type Answer = () => Response | Promise<Response>;

/** The agent alone. */
function agent(respond: Answer) {
  const requests: { url: string; init: RequestInit }[] = [];
  const used: unknown[] = [];
  const fake = async (url: unknown, init: RequestInit = {}) => (requests.push({ url: String(url), init }), respond());
  const options = { key: KEY, addUsage: async (tokens: unknown) => void used.push(tokens), fetch: fake as typeof fetch };
  return { ask: createTodoAgent(options), balance: createDeepSeek(options).balance, requests, used };
}

/** The server with the list open on the glasses. */
async function withList(respond: Answer, ...items: string[]) {
  const web = { respond, requests: [] as { said: string; list: string[]; at: number[] }[] };
  const fake = async (url: unknown, init: RequestInit = {}) => {
    if (String(url).endsWith("/user/balance")) return Response.json({ balance_infos: [{ currency: "USD", total_balance: "4.98" }] });
    web.requests.push(JSON.parse(JSON.parse(String(init.body)).messages[1].content));
    return web.respond();
  };
  const t = await start(undefined, { deepseekKey: KEY, fetch: fake as typeof fetch });
  await t.flip("todo", true);
  const todos = items.length ? await t.todos({ add: items }) : [];
  const { card } = (await t.say("todo")).body;
  const tell = async (text: string, more = {}) => t.say(text, { card_id: card.id, ...more });
  const lit = async (): Promise<ScreenCard | undefined> => {
    for (let i = 0; i < 100; i++) {
      const next = await t.next();
      if (next) {
        await t.event({ type: "delivered", card_id: next.id });
        return next;
      }
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  const texts = async () => (await t.todos()).map(({ text }) => text);
  return { ...t, web, todos0: () => todos[0], tell, lit, texts };
}

test("one small request: the cheap model, no thinking, the key only in its header", async () => {
  const { ask, requests, used } = agent(reply({ say: "Hello" }));
  for (const words of ["Hi", "And now?"]) await ask(words, LIST, ["id1", "id3"]);
  for (const [i, said] of ["Hi", "And now?"].entries()) {
    const { url, init } = requests[i];
    const { messages, ...rest } = JSON.parse(init.body as string);
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.deepEqual(rest, { model: "deepseek-flash", thinking: { type: "disabled" }, response_format: { type: "json_object" }, max_tokens: 160, temperature: 0, stream: false });
    assert.deepEqual(messages.map((m: any) => m.role), ["system", "user"]);
    assert.equal(messages[1].content, JSON.stringify({ said, list: ["1. milk", "2. eggs", "3. call Ann"], at: [1, 3] }));
    assert.equal(messages[0].content, JSON.parse(requests[0].init.body as string).messages[0].content, "the same each time, so that it is billed as cached");
    assert.match(messages[0].content, /JSON/);
    assert.ok(messages[0].content.length < 850, `${messages[0].content.length} characters of instructions`);
    assert.deepEqual([init.method, init.redirect, init.signal instanceof AbortSignal], ["POST", "error", true]);
    assert.deepEqual(init.headers, { authorization: `Bearer ${KEY}`, "content-type": "application/json" });
    assert.ok(!(url + init.body).includes(KEY));
  }
  assert.deepEqual(used, Array(2).fill({ input: 230, cached: 128, output: 20 }));
});

test("says what to change, and confirms it itself when the model doesn't", async () => {
  const cases: [object, object][] = [
    [{ say: "Tea it is", add: ["tea"], done: [] }, { say: "Tea it is", add: ["tea"], remove: [] }],
    [{ add: [" tea ", "jam"], done: [2, 2] }, { say: "Added: tea, jam\nDone: eggs", add: ["tea", "jam"], remove: ["id2"] }],
    [{ say: " ", add: null, done: [1, 3] }, { say: "Done: milk, call Ann", add: [], remove: ["id1", "id3"] }],
    // Never claims what will not happen
    [{ say: "All done!", done: [4] }, { say: "Nothing changed: no such to-do", add: [], remove: [] }],
    [{ say: "All done!", add: ["tea"], done: [1, 0] }, { say: "Nothing changed: no such to-do", add: [], remove: [] }],
    [{ say: "All done!", add: ["a", "b", "c"], done: [1, 2, 3] }, { say: "Nothing changed: at most 5 to-dos at once", add: [], remove: [] }],
  ];
  for (const [answer, order] of cases) assert.deepEqual(await agent(reply({ ...answer, more: "ignored" })).ask("Go", LIST, []), order);
});

test("an unusable answer changes nothing, is counted, and is not tried again", async () => {
  const bad: Answer[] = [
    raw('{"say": "Hel', "length"), raw('{"say": "Hi"}', "content_filter"), raw("   "), raw(null),
    ...[{}, { say: "", add: [], done: [] }, "Hi", null, [], { say: 5 }, { add: "tea" }, { add: [5] }, { add: [""] }, { add: ["x".repeat(61)] }, { done: [1.5] }, { done: ["1"] }].map(reply),
  ];
  for (const respond of bad) {
    const { ask, requests, used } = agent(respond);
    await assert.rejects(ask("Go", LIST, []));
    assert.deepEqual([requests.length, used.length], [1, 1]);
  }
});

test("from a word on the glasses to the changed list, without the key in any reply", async () => {
  const t = await withList(reply({ say: "Added tea", add: ["Tea"], done: [1] }), "Milk", "Eggs");
  for (let i = 0; i < 2; i++) assert.deepEqual((await t.tell("Helm, add tea, this is done", { event_id: "e" })).body, { applied: i === 0 }, "a retry");
  const card = (await t.lit())!;
  assert.deepEqual([card.pages, card.side[0]], [["Added tea"], "To-do list"]);
  assert.deepEqual(t.web.requests, [{ said: "add tea, this is done", list: ["1. Milk", "2. Eggs"], at: [1, 2] }]);
  assert.deepEqual(await t.texts(), ["Eggs", "Tea"]);
  const kept = await t.read(card.id!);
  assert.deepEqual([kept.module, kept.gate_reason], ["todo", "now: the wearer asked for it"]);
  assert.equal(await t.heard(), null, "agents hear nothing of it");
  const use = (await t.api("GET", "/v1/deepseek")).body;
  assert.deepEqual(use, { ready: true, on: true, limit: TOKENS_A_DAY, today: { calls: 1, tokens: 250 }, month: { calls: 1, input: 230, cached: 128, output: 20 }, balance: "4.98 USD" });
  for (const path of ["status", "log"]) assert.ok(!JSON.stringify((await t.api("GET", `/v1/${path}`)).body).includes(KEY), path);
});

test("sends the whole list and which to-dos are on the screen, as they are now", async () => {
  const t = await withList(reply({ say: "OK" }), ...Array.from({ length: 12 }, (_, i) => `Item ${i}`));
  const tell = async (page: number) => (await t.tell("this", { page }), await t.lit(), t.web.requests.at(-1)!);
  assert.deepEqual([(await tell(1)).at, (await tell(9)).at], [[10, 11, 12], []]);
  await t.todos({ remove: [t.todos0().id] });
  const { list, at } = await tell(0);
  assert.deepEqual([list.length, list[0], at], [11, "1. Item 1", [1, 2, 3, 4, 5, 6, 7, 8]], "one that is gone is on no page");
});

test("one change after the other, each with the list as it was when it was said", async () => {
  let running = 0;
  let most = 0;
  const t = await withList(async () => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return reply({ say: "OK" })();
  });
  await Promise.all([t.tell("one"), t.tell("two")]);
  assert.ok((await t.lit()) && (await t.lit()));
  assert.deepEqual([most, t.web.requests.map(({ said }) => said)], [1, ["one", "two"]]);
});

test("says on the glasses why nothing changed, and never logs the key or what was said", async () => {
  const fail = (error: Error) => () => Promise.reject(error);
  const cases: [Answer, string, string][] = [
    [() => new Response("no", { status: 401 }), ": wrong DeepSeek key", ": wrong DeepSeek key"],
    [() => new Response("no", { status: 402 }), ": no DeepSeek credit left", ": no DeepSeek credit left"],
    [() => new Response("no", { status: 503 }), ": DeepSeek error 503", ": DeepSeek error 503"],
    [fail(new DOMException("private words", "TimeoutError")), ": too slow", ": too slow"],
    [fail(new TypeError(`${KEY} private words`)), "", ": TypeError"],
    [() => new Response("<html>"), "", ": SyntaxError"],
    [raw("private words"), "", ": SyntaxError"],
    [raw("{", "length"), ": cut off", ": cut off"],
    [reply({}), ": empty answer", ": empty answer"],
  ];
  const t = await withList(cases[0][0], "Milk");
  for (const [respond, card, log] of cases) {
    errors.mock.resetCalls();
    t.web.respond = respond;
    await t.tell("private words");
    assert.equal((await t.lit())!.pages.join(" ").replaceAll("\n", " "), `The to-do list could not be changed${card}`);
    assert.deepEqual(logged(), [`To-do list could not be changed${log}`]);
  }
  assert.deepEqual(await t.texts(), ["Milk"]);
});

test("a change that the list refuses is not claimed", async () => {
  const t = await withList(reply({ say: "All done!", add: ["One more"] }), ...Array.from({ length: 30 }, (_, i) => `Item ${i}`));
  await t.tell("one more");
  assert.match((await t.lit())!.pages.join(), /could not be changed/);
  assert.equal((await t.texts()).length, 30);
});

test("stops at the day's limit, and while it is switched off, without a request", async () => {
  const t = await withList(reply({ say: "OK" }));
  await t.db.query("insert into usage (day, calls, input, cached, output) values ('2026-01-15', 1, $1, 0, 0)", [TOKENS_A_DAY - 1]);
  await t.tell("one");
  assert.deepEqual((await t.lit())!.pages, ["OK"]);
  await t.tell("two");
  assert.deepEqual((await t.lit())!.pages, ["Changes by voice are done for today"]);
  await t.flip("todo", false);
  assert.deepEqual((await t.tell("three")).body.card.pages, ["To-dos are off"]);
  assert.equal(t.web.requests.length, 1);
});

test("without a key the list opens, and says what it needs to be changed", async () => {
  const t = await start();
  await t.flip("todo", true);
  const { card } = (await t.say("todo")).body;
  assert.match((await t.say("add tea", { card_id: card.id })).body.card.pages.join(" "), /DeepSeek/);
  const { ready, on, balance } = (await t.api("GET", "/v1/deepseek")).body;
  assert.deepEqual([ready, on, balance], [false, true, null]);
});

test("counts tokens for the day and the month in UTC", async () => {
  const t = await start("2026-01-30T23:00:00Z", { deepseekKey: KEY, fetch: (() => assert.fail("nothing that needs DeepSeek is on")) as unknown as typeof fetch });
  let now = Date.parse("2026-01-30T23:00:00Z");
  const usage = new Usage(new Turns(t.db, () => new Date(now)));
  await usage.add({ input: 100, cached: 60, output: 10 });
  await Promise.all([1, 2].map(() => usage.add({ input: 200, cached: 0, output: 20 })));
  assert.deepEqual(await usage.used(), { today: { calls: 3, tokens: 550 }, month: { calls: 3, input: 500, cached: 60, output: 50 } });
  const { on, balance, today } = (await t.api("GET", "/v1/deepseek")).body;
  assert.deepEqual([on, balance, today.calls], [false, null, 3], "not even the balance is asked for");
  now += 2 * HOUR; // the 31st
  await usage.add({ input: 1, cached: 0, output: 1 });
  assert.deepEqual(await usage.used(), { today: { calls: 1, tokens: 2 }, month: { calls: 4, input: 501, cached: 60, output: 51 } });
  now += 24 * HOUR; // February
  assert.deepEqual(await usage.used(), { today: { calls: 0, tokens: 0 }, month: { calls: 0, input: 0, cached: 0, output: 0 } });
});

test("reads the balance, or null when it can't", async () => {
  const info = (currency: string, total_balance: unknown) => ({ currency, total_balance });
  const balance = (...balance_infos: object[]) => () => Response.json({ is_available: true, balance_infos });
  const t = agent(balance(info("CNY", "0.00"), info("USD", "4.98")));
  assert.equal(await t.balance(), "4.98 USD");
  const [{ url, init }] = t.requests;
  assert.equal(url, "https://api.deepseek.com/user/balance");
  assert.deepEqual([init.method, init.body, init.redirect, init.headers], ["GET", undefined, "error", { authorization: `Bearer ${KEY}` }]);
  assert.equal(await agent(balance(info("CNY", "110.00"))).balance(), "110.00 CNY");
  for (const bad of [balance(), balance(info("USD", 5)), () => new Response("no", { status: 401 }), () => new Response("<html>"), () => Promise.reject(new TypeError())]) {
    assert.equal(await agent(bad).balance(), null);
  }
});
