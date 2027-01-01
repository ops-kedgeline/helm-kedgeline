// The web search, with a made-up Tavily and DeepSeek.
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { type Feature, HELPER_TOKENS_A_DAY, type ScreenCard } from "../../shared/contract.ts";
import { createSearch } from "../src/search.ts";
import { setup as start } from "./helper.ts";

const TAVILY = "tvly-secret";
const errors = mock.method(console, "error", () => {});
const logged = () => errors.mock.calls.map((call) => call.arguments.join(" "));
beforeEach(() => errors.mock.resetCalls());

const PAGE = { title: "Harbour", url: "https://harbour.example/tides", content: "High water is at 23:40.", score: 0.9 };
const found = (results: unknown[] = [PAGE]) => () => Response.json({ query: "", results });
const wrote = (content: string | null, finish_reason = "stop") => () =>
  Response.json({ choices: [{ finish_reason, message: { role: "assistant", content } }], usage: { prompt_tokens: 900, prompt_cache_hit_tokens: 128, completion_tokens: 20 } });
type Answer = () => Response | Promise<Response>;

function outside(tavily: Answer = found(), deepseek: Answer = wrote("At 23:40.")) {
  const requests: { url: string; headers: any; body: any }[] = [];
  const answers = { tavily, deepseek };
  const fake = async (url: unknown, init: RequestInit = {}) => {
    requests.push({ url: String(url), headers: init.headers, body: JSON.parse(String(init.body ?? "null")) });
    return String(url).startsWith("https://api.tavily.com/") ? answers.tavily() : answers.deepseek();
  };
  return { requests, answers, fetch: fake as typeof fetch, seen: (i = -1) => JSON.parse(requests.at(i)!.body.messages[1].content) };
}
/** The server with the search switched on, and the next card that lights up. */
async function setup(web = outside()) {
  const t = await start("2026-01-15T21:05:00Z", undefined, { tavilyKey: TAVILY, fetch: web.fetch });
  assert.equal((await t.flip("search", true)).status, 200);
  const lit = async (): Promise<ScreenCard | undefined> => {
    for (let i = 0; i < 50; i++) {
      const card = await t.next();
      if (card) {
        await t.event({ type: "delivered", card_id: card.id });
        return card;
      }
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
  };
  return { ...t, web, lit, log: async () => (await t.api("GET", "/v1/log")).body.entries.map((e: any) => [e.what, e.note]) };
}

test("one small request to each, with each key only in its own header", async () => {
  const web = outside(found([{ ...PAGE, content: "x".repeat(2_000) }, { url: "https://b.example", title: null }]));
  const used: unknown[] = [];
  const search = createSearch({ tavilyKey: TAVILY, deepseekKey: "sk-secret", addUsage: async (tokens) => void used.push(tokens), fetch: web.fetch });
  assert.deepEqual(await search("When is high water?", "Thursday 2026-01-15 21:05"), { text: "At 23:40.", sources: [PAGE.url, "https://b.example"] });
  const [tavily, deepseek] = web.requests;
  assert.deepEqual([tavily.url, tavily.headers.authorization, tavily.body], ["https://api.tavily.com/search", `Bearer ${TAVILY}`, { query: "When is high water?", max_results: 5, search_depth: "basic" }]);
  assert.deepEqual([deepseek.url, deepseek.headers.authorization, deepseek.body.model, deepseek.body.max_tokens], ["https://api.deepseek.com/chat/completions", "Bearer sk-secret", "deepseek-flash", 160]);
  assert.deepEqual(web.seen(), { now: "Thursday 2026-01-15 21:05", asked: "When is high water?", results: [{ title: "Harbour", text: "x".repeat(800) }, { title: null, text: "" }] });
  assert.deepEqual(used, [{ input: 900, cached: 128, output: 20 }]);
  await search("x".repeat(1_000), "", { asked: "before", answered: "" });
  assert.equal(web.requests[2].body.query.length, 400);
});

test("a question without the wake word lights up an answer, with its sources, whatever the gate says", async () => {
  const t = await setup();
  await t.gate({ quiet: { from: "00:00", to: "23:59", timezone: "UTC" }, max_now_per_hour: 1 });
  assert.deepEqual((await t.say("When is high water?")).body, { applied: true });
  const card = (await t.lit())!;
  assert.deepEqual([card.pages, card.side[0]], [["At 23:40."], "Web search"]);
  const kept = await t.read(card.id!);
  assert.deepEqual([kept.module, kept.body, kept.context], ["search", `When is high water?\n${PAGE.url}`, { asked: "When is high water?", answered: "At 23:40." }]);
  assert.equal(t.web.seen().now, "Thursday 2026-01-15 21:05");
  assert.deepEqual((await t.log()).slice(1, 3), [["arrived", "now: the wearer asked for it"], ["searched", "When is high water?"]]);
  assert.equal(await t.heard(), null, "agents hear nothing of it");
  assert.equal((await t.api("GET", "/v1/status")).body.now_last_hour, 0, "it doesn't use up the hour's cards");
});

test("a reply asks again, with what came before", async () => {
  const t = await setup();
  await t.say("When is high water?");
  const { id } = (await t.lit())!;
  await t.say("and tomorrow?", { card_id: id });
  assert.ok(await t.lit());
  assert.equal(t.web.requests[2].body.query, "and tomorrow? (When is high water?)");
  assert.deepEqual(t.web.seen().before, { asked: "When is high water?", answered: "At 23:40." });
  await t.flip("search", false);
  assert.deepEqual((await t.say("and then?", { card_id: id })).body.card.pages, ["The web search is off"]);
  assert.equal(t.web.requests.length, 4);
});

test("who gets the words: what was chosen in the menu, then the commands, then the web", async () => {
  const t = await setup();
  await t.flip("todo", true);
  const said = async (text: string, fields = {}) => (await t.say(text, fields)).body.card?.pages[0] ?? null;
  assert.equal(await said("todo"), "Nothing to do");
  assert.equal(await said("helm, call Ann"), null);
  assert.equal((await t.heard())!.text, "call Ann");
  assert.equal(await said("today"), "The calendar is off", "not a question for the web");
  assert.equal(await said("call Bob", { module: "agents" }), null);
  assert.equal((await t.heard())!.text, "call Bob");
  assert.equal(t.web.requests.length, 0);
  assert.equal(await said("todo", { module: "search" }), null);
  assert.ok(await t.lit());
  assert.equal(t.web.requests[0].body.query, "todo");
  assert.equal((await t.say("x", { module: "todo" })).status, 422);
  assert.equal((await t.say("x", { module: "nonsense" })).status, 422);
});

test("the menu has what is switched on, and opens it", async () => {
  const t = await setup();
  const menu = async () => (await t.device("POST", "/v1/device/info-bar", {})).body.menu.map(({ id }: { id: Feature }) => id);
  assert.deepEqual(await menu(), ["search", "agents"]);
  await t.flip("todo", true);
  await t.flip("agents", false);
  assert.deepEqual(await menu(), ["search", "todo"]);
  await t.todos({ add: ["Milk"] });
  const { card } = (await t.event({ type: "open", module: "todo" })).body;
  assert.deepEqual([card.pages, card.side[0]], [["- Milk"], "To-do list"]);
  assert.deepEqual((await t.log())[0], ["command", "To-do list"]);
  assert.deepEqual((await t.event({ type: "open", module: "calendar" })).body.card.pages, ["The calendar is off"]);
  assert.equal((await t.event({ type: "open", module: "search" })).status, 422);
  assert.deepEqual((await t.say("hi", { module: "agents" })).body.card.pages, ["Agents are off"]);
  await t.flip("agents", true);
  assert.equal(await t.heard(), null, "nothing was kept for later");
});

test("needs both keys", async () => {
  const t = await start();
  const { status, body } = await t.flip("search", true);
  assert.deepEqual([status, body.error], [409, "The web search needs a Tavily key and a DeepSeek key in the server's settings first."]);
});

test("says on the glasses why there is no answer, and never what a service wrote", async () => {
  const secret = "your key tvly-secret asked about my health";
  const broken = (status: number) => () => new Response(secret, { status });
  const late = () => Promise.reject(Object.assign(new Error(secret), { name: "TimeoutError" }));
  const cases: [Answer, Answer, string][] = [
    [broken(401), wrote("x"), "The web search failed: wrong Tavily key"],
    [broken(432), wrote("x"), "The web search failed: no Tavily searches left"],
    [broken(500), wrote("x"), "The web search failed: Tavily error 500"],
    [late, wrote("x"), "The web search failed: too slow"],
    [() => new Response(secret), wrote("x"), "The web search failed"],
    [found([]), wrote("x"), "Nothing found"],
    [found(), broken(402), "The web search failed: no DeepSeek credit left"],
    [found(), wrote("x", "length"), "The web search failed: cut off"],
    [found(), wrote("  "), "The web search failed: empty answer"],
  ];
  const t = await setup();
  for (const [tavily, deepseek, says] of cases) {
    Object.assign(t.web.answers, { tavily, deepseek });
    await t.say("my health");
    assert.equal((await t.lit())!.pages.join(" ").replaceAll("\n", " "), says);
  }
  assert.equal(logged().length, cases.length - 1);
  for (const line of logged()) assert.ok(!/health|secret/.test(line), line);
  Object.assign(t.web.answers, { tavily: found(), deepseek: wrote("Better.") });
  await t.say("and now?");
  assert.deepEqual((await t.lit())!.pages, ["Better."], "one failure does not stop the next");
});

test("stops for the day at the limit it shares with Helm's own agent", async () => {
  const t = await setup();
  await t.db.query("insert into usage (day, calls, input, cached, output) values ('2026-01-15', 1, $1, 0, 0)", [HELPER_TOKENS_A_DAY - 1]);
  await t.say("one more");
  assert.deepEqual((await t.lit())!.pages, ["At 23:40."]);
  await t.say("too many");
  assert.deepEqual((await t.lit())!.pages, ["The web search is done for today"]);
  assert.equal(t.web.requests.length, 2);
});
