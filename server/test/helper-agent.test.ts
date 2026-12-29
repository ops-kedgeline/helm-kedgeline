import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { HELPER_TOKENS_A_DAY, type Response as Heard, type Todo } from "../../shared/contract.ts";
import { createHelper, type HelperStore } from "../src/helper.ts";

const KEY = "sk-secret";
const at = "2026-01-15T12:00:00.000Z";
const errors = mock.method(console, "error", () => {});
const logged = () => errors.mock.calls.map((call) => call.arguments.join(" "));
beforeEach(() => errors.mock.resetCalls());

const message = (text: string, more: Partial<Heard> = {}): Heard => ({ id: text, text, option: null, created_at: at, card: null, context: null, ...more });
const LIST: Todo[] = ["milk", "eggs", "call Ann"].map((text, i) => ({ id: `id${i + 1}`, text, created_at: at }));
const LIST_CARD: Heard["card"] = { id: "t", module: "todo", source: "To-do list", text: "To-do list", body: null };
const inList = (text: string, on = ["id2"], todos = LIST) => message(text, { card: LIST_CARD, context: { todos, on } });

const usage = { prompt_tokens: 230, prompt_cache_hit_tokens: 128, prompt_cache_miss_tokens: 102, completion_tokens: 20, total_tokens: 250 };
const raw = (content: string | null, finish_reason = "stop") => () =>
  Response.json({ choices: [{ index: 0, finish_reason, message: { role: "assistant", content } }], usage });
const reply = (content: unknown) => raw(JSON.stringify(content));

/** A helper with a queue, a made-up DeepSeek and a store that writes down what it is told. */
function setup(messages: Heard[], respond: () => Response | Promise<Response> = reply({ say: "Hello" }), more: Partial<HelperStore> = {}) {
  const queue = [...messages];
  const requests: { url: string; init: RequestInit }[] = [];
  const said: string[] = [];
  const changes: unknown[] = [];
  const used: unknown[] = [];
  const store: HelperStore = {
    claim: async () => queue.shift() ?? null,
    say: async (text) => said.push(text),
    todos: async (change) => (changes.push(change), []),
    todosOn: async () => true,
    used: async () => ({ today: { calls: 0, tokens: 0 }, month: { calls: 0, input: 0, cached: 0, output: 0 } }),
    addUsage: async (tokens) => void used.push(tokens),
    ...more,
  };
  const fake = async (url: unknown, init: RequestInit = {}) => (requests.push({ url: String(url), init }), respond());
  const helper = createHelper({ key: KEY, store, fetch: fake as typeof fetch });
  const run = () => (helper.wake(), helper.idle());
  const seen = (i = 0) => JSON.parse(JSON.parse(requests[i].init.body as string).messages[1].content);
  return { helper, queue, requests, said, changes, used, run, seen };
}

test("one small request: the cheap model, no thinking, no history, the key only in its header", async () => {
  const t = setup([message("Hi"), message("And now?")]);
  await t.run();
  assert.equal(t.requests.length, 2);
  for (const [i, words] of ["Hi", "And now?"].entries()) {
    const { url, init } = t.requests[i];
    const { messages, ...rest } = JSON.parse(init.body as string);
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.deepEqual(rest, {
      model: "deepseek-flash", thinking: { type: "disabled" }, response_format: { type: "json_object" }, max_tokens: 160, temperature: 0, stream: false,
    });
    assert.deepEqual(messages.map((m: any) => m.role), ["system", "user"]);
    assert.equal(messages[1].content, JSON.stringify({ said: words }));
    assert.equal(messages[0].content, JSON.parse(t.requests[0].init.body as string).messages[0].content);
    assert.match(messages[0].content, /JSON/);
    assert.ok(messages[0].content.length < 850, `${messages[0].content.length} characters of instructions`);
    assert.deepEqual([init.method, init.redirect, init.signal instanceof AbortSignal], ["POST", "error", true]);
    assert.deepEqual(init.headers, { authorization: `Bearer ${KEY}`, "content-type": "application/json" });
    assert.ok(!(url + init.body).includes(KEY));
  }
  assert.deepEqual(t.said, ["Hello", "Hello"]);
  assert.deepEqual(t.used, Array(2).fill({ input: 230, cached: 128, output: 20 }));
  assert.deepEqual(t.changes, []);
});

test("sends the card, with at most 1,000 characters of its body", async () => {
  const card = { id: "c", module: "agents" as const, text: "Build failed", source: "ci" };
  const t = setup([message("Why?", { card: { ...card, body: "x".repeat(1500) } }), message("Why?", { card: { ...card, body: null } })]);
  await t.run();
  assert.deepEqual(t.seen(0), { said: "Why?", card: { source: "ci", text: "Build failed", body: "x".repeat(1000) } });
  assert.deepEqual(t.seen(1), { said: "Why?", card: { source: "ci", text: "Build failed" } });
});

test("sends what was chosen like what was said", async () => {
  const t = setup([message("", { text: null, option: "Later", card: { id: "c", module: "helper", source: "Helm", text: "Now?", body: null } })]);
  await t.run();
  assert.deepEqual(t.seen(0), { said: "Later", card: { source: "Helm", text: "Now?" } });
});

test("sends the numbered list and the items on the page", async () => {
  const t = setup([inList("Done"), inList("Done", ["id1", "id3"]), inList("Add tea", [], [])]);
  await t.run();
  const list = ["1. milk", "2. eggs", "3. call Ann"];
  assert.deepEqual([t.seen(0), t.seen(1), t.seen(2)], [{ said: "Done", list, at: [2] }, { said: "Done", list, at: [1, 3] }, { said: "Add tea", list: [], at: [] }]);
});

test("changes the list, and confirms it itself when the model doesn't", async () => {
  const cases: [object, string, object][] = [
    [{ say: "Tea it is", add: ["tea"], done: [] }, "Tea it is", { add: ["tea"], remove: [] }],
    [{ add: [" tea ", "jam"], done: [2, 2] }, "Added: tea, jam\nDone: eggs", { add: ["tea", "jam"], remove: ["id2"] }],
    [{ say: " ", add: null, done: [1, 3] }, "Done: milk, call Ann", { add: [], remove: ["id1", "id3"] }],
  ];
  for (const [answer, card, change] of cases) {
    const t = setup([inList("Go")], reply({ ...answer, more: "ignored" }));
    await t.run();
    assert.deepEqual([t.said, t.changes], [[card], [change]]);
  }
});

test("never claims a change that did not happen", async () => {
  const claim = { say: "All done!" };
  const refuse = { todos: async () => { throw new Error("full"); } };
  const cases: [Heard, object, string, Partial<HelperStore>?][] = [
    [inList("Go"), { done: [4] }, "Nothing changed: no such to-do"],
    [inList("Go"), { done: [1, 0] }, "Nothing changed: no such to-do"],
    [message("Go"), { done: [1] }, "Nothing changed: no such to-do"],
    [inList("Go"), { add: ["a", "b", "c"], done: [1, 2, 3] }, "Nothing changed: at most 5 to-dos at once"],
    [inList("Go"), { add: ["tea"] }, "To-dos are off", { todosOn: async () => false }],
    [inList("Go"), { add: ["tea"] }, "The to-do list could not be changed", refuse],
  ];
  for (const [heard, answer, card, store] of cases) {
    const t = setup([heard], reply({ ...claim, ...answer }), store);
    await t.run();
    assert.deepEqual([t.said, t.changes], [[card], []]);
  }
});

test("an unusable answer changes nothing, is counted, and is not tried again", async () => {
  const cases: [() => Response, string][] = [
    [raw('{"say": "Hel', "length"), ": cut off"],
    [raw('{"say": "Hi"}', "content_filter"), ": cut off"],
    [reply({}), ": empty answer"],
    [reply({ say: "", add: [], done: [] }), ": empty answer"],
    [raw("   "), ""],
    [raw(null), ""],
    ...["Hi", null, [], { say: 5 }, { add: "tea" }, { add: [5] }, { add: [""] }, { add: ["x".repeat(61)] }, { done: [1.5] }, { done: ["1"] }]
      .map((bad): [() => Response, string] => [reply(bad), ""]),
  ];
  for (const [respond, why] of cases) {
    const t = setup([inList("Go")], respond);
    await t.run();
    assert.deepEqual([t.said, t.changes, t.used.length, t.requests.length], [[`Helm's agent could not answer${why}`], [], 1, 1]);
  }
});

test("says so when DeepSeek fails, naming a wrong key and an empty balance", async () => {
  const fail = (error: Error) => () => Promise.reject(error);
  const cases: [() => Response | Promise<Response>, string, string][] = [
    [() => new Response("no", { status: 401 }), ": wrong DeepSeek key", ": wrong DeepSeek key"],
    [() => new Response("no", { status: 402 }), ": no DeepSeek credit left", ": no DeepSeek credit left"],
    [() => new Response("no", { status: 503 }), ": DeepSeek error 503", ": DeepSeek error 503"],
    [fail(new DOMException("", "TimeoutError")), ": too slow", ": too slow"],
    [fail(new TypeError("fetch failed")), "", ": TypeError"],
    [() => new Response("<html>"), "", ": SyntaxError"],
    [() => Response.json({}), "", ": ZodError"],
  ];
  for (const [respond, card, log] of cases) {
    errors.mock.resetCalls();
    const t = setup([message("Hi")], respond);
    await t.run();
    assert.deepEqual([t.said, t.requests.length], [[`Helm's agent could not answer${card}`], 1]);
    assert.deepEqual(logged(), [`Helm's agent could not answer${log}`]);
  }
});

test("never logs the key or what was said", async () => {
  const leak = () => { throw new Error(`${KEY} private words`); };
  const words = [message("private words")];
  for (const t of [
    setup(words, raw("private words")),
    setup(words, leak),
    setup(words, undefined, { say: async () => leak() }),
    setup(words, undefined, { claim: async () => leak() }),
    setup(words, undefined, { claim: async () => Promise.reject("private words") }),
  ]) await t.run();
  assert.equal(logged().length, 5);
  assert.doesNotMatch(logged().join(), /secret|private/);
});

test("stops at the day's limit, with a card but no request", async () => {
  for (const [tokens, requests, card] of [[HELPER_TOKENS_A_DAY - 1, 1, "Hello"], [HELPER_TOKENS_A_DAY, 0, "Helm's agent is done for today"]] as const) {
    const t = setup([message("Hi")], undefined, { used: async () => ({ today: { calls: 9, tokens }, month: { calls: 9, input: 0, cached: 0, output: 0 } }) });
    await t.run();
    assert.deepEqual([t.requests.length, t.said], [requests, [card]]);
  }
});

test("asks nothing when it can't tell what was used", async () => {
  const t = setup([message("Hi")], undefined, { used: async () => { throw new Error("database"); } });
  await t.run();
  assert.deepEqual([t.requests.length, t.said], [0, ["Helm's agent could not answer"]]);
});

test("answers one message at a time, and hears a wake while it is busy", async () => {
  let running = 0;
  let most = 0;
  const t = setup([message("1"), message("2")], async () => {
    most = Math.max(most, ++running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return reply({ say: "Hello" })();
  });
  await t.helper.idle(); // nothing to wait for yet
  t.helper.wake();
  t.helper.wake();
  await t.helper.idle();
  assert.deepEqual([most, t.said.length], [1, 2]);
  t.queue.push(message("3"));
  await t.run();
  assert.equal(t.said.length, 3);
});

test("a wake is not lost when it comes while the queue is found empty", async () => {
  let looks = 0;
  const t = setup([], undefined, {
    claim: async () => {
      looks++;
      if (looks === 1) t.helper.wake(); // a message came in just after this look
      return looks === 2 ? message("Late") : null;
    },
  });
  await t.run();
  assert.deepEqual([looks, t.said], [3, ["Hello"]]);
});

test("a failing store ends nothing: the next message still gets its card", async () => {
  let cards = 0;
  const t = setup([message("1"), message("2")], undefined, { say: async () => { if (++cards === 1) throw new Error("database"); } });
  await t.run();
  assert.equal(cards, 2);
  let looks = 0;
  const u = setup([], undefined, { claim: () => { if (++looks === 1) throw new Error("database"); return Promise.resolve(looks === 2 ? message("Hi") : null); } });
  await u.run();
  assert.deepEqual([looks, u.said], [1, []]);
  await u.run();
  assert.deepEqual(u.said, ["Hello"]);
});

test("reads the balance, or null when it can't", async () => {
  const info = (currency: string, total_balance: unknown) => ({ currency, total_balance, granted_balance: "0.00", topped_up_balance: "0.00" });
  const balance = (...balance_infos: object[]) => () => Response.json({ is_available: true, balance_infos });
  const t = setup([], balance(info("CNY", "0.00"), info("USD", "4.98")));
  assert.equal(await t.helper.balance(), "4.98 USD");
  const [{ url, init }] = t.requests;
  assert.equal(url, "https://api.deepseek.com/user/balance");
  assert.deepEqual([init.method, init.body, init.redirect, init.headers], ["GET", undefined, "error", { authorization: `Bearer ${KEY}` }]);
  assert.deepEqual([t.used, t.said], [[], []]);
  assert.equal(await setup([], balance(info("CNY", "110.00"))).helper.balance(), "110.00 CNY");
  for (const bad of [balance(), balance(info("USD", 5)), () => new Response("no", { status: 401 }), () => new Response("<html>"), () => Promise.reject(new TypeError())]) {
    assert.equal(await setup([], bad).helper.balance(), null);
  }
});
