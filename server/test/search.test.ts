// The web search, with a made-up Tavily and DeepSeek.
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { type Feature, LIT_PER_HOUR, type ScreenCard, TOKENS_A_DAY } from "../../shared/contract.ts";
import { createSearch } from "../src/search.ts";
import { KEY, setup as start } from "./helper.ts";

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
  const t = await start("2026-01-15T21:05:00Z", { tavilyKey: TAVILY, deepseekKey: KEY, fetch: web.fetch });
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
  assert.deepEqual(await search("When is high water?", "Thursday 2026-01-15 21:05"), { asked: "When is high water?", text: "At 23:40.", sources: [PAGE.url, "https://b.example"] });
  const [tavily, deepseek] = web.requests;
  assert.deepEqual([tavily.url, tavily.headers.authorization, tavily.body], ["https://api.tavily.com/search", `Bearer ${TAVILY}`, { query: "When is high water?", max_results: 5, search_depth: "basic" }]);
  assert.deepEqual([deepseek.url, deepseek.headers.authorization, deepseek.body.model, deepseek.body.max_tokens], ["https://api.deepseek.com/chat/completions", "Bearer sk-secret", "deepseek-flash", 160]);
  assert.deepEqual(web.seen(), { now: "Thursday 2026-01-15 21:05", asked: "When is high water?", results: [{ title: "Harbour", text: "x".repeat(800) }, { title: null, text: "" }] });
  assert.deepEqual(used, [{ input: 900, cached: 128, output: 20 }]);
  await search("x".repeat(1_000), "");
  assert.equal(web.requests[2].body.query.length, 400);
});

test("a question without the wake word lights up an answer, with its sources, however many cards came before", async () => {
  const t = await setup();
  await t.litAlready(LIT_PER_HOUR);
  assert.deepEqual((await t.say("When is high water?")).body, { applied: true });
  const card = (await t.lit())!;
  assert.deepEqual([card.pages, card.title], [["At 23:40."], "When is high water?"]);
  const kept = await t.read(card.id!);
  assert.deepEqual([kept.module, kept.body, kept.context], ["search", `When is high water?\n${PAGE.url}`, { asked: "When is high water?", answered: "At 23:40." }]);
  assert.equal(t.web.seen().now, "Thursday 2026-01-15 21:05");
  assert.deepEqual((await t.log()).slice(1, 3), [["arrived", "now: the wearer asked for it"], ["searched", "When is high water?"]]);
  assert.equal(await t.heard(), null, "agents hear nothing of it");
  assert.equal((await t.api("GET", "/v1/status")).body.now_last_hour, LIT_PER_HOUR, "it doesn't use up the hour's cards");
});

/** DeepSeek writes this search first, and then the answer. */
const inTwo = (t: Awaited<ReturnType<typeof setup>>, search: Answer, answer = wrote("She studied in Hull.")) => {
  let asked = 0;
  t.web.answers.deepseek = () => (asked++ ? answer : search)();
};
const WHO = { asked: "Who is Mary Kedge?", answered: "Mary Kedge builds ships." };

test("a reply is looked up as a question that stands by itself", async () => {
  const t = await setup();
  t.web.answers.deepseek = wrote(WHO.answered);
  await t.say(WHO.asked);
  const { id } = (await t.lit())!;
  inTwo(t, wrote("Where did Mary Kedge study?"));
  await t.say("where did she study", { card_id: id });
  const card = (await t.lit())!;
  assert.deepEqual([card.title, card.pages], ["Where did Mary Kedge study?", ["She studied in Hull."]]);
  const [rewrite, tavily, answer] = t.web.requests.slice(2);
  assert.deepEqual(JSON.parse(rewrite.body.messages[1].content), { before: WHO, asked: "where did she study" });
  assert.equal(tavily.body.query, "Where did Mary Kedge study?");
  assert.equal(JSON.parse(answer.body.messages[1].content).asked, "Where did Mary Kedge study?");
  const kept = await t.read(card.id!);
  assert.equal(kept.body, `where did she study\n${PAGE.url}`, "the log has the wearer's own words");
  assert.equal((kept.context as { asked: string }).asked, "Where did Mary Kedge study?", "so that the next one knows who she is too");
  await t.flip("search", false);
  assert.deepEqual((await t.say("and then?", { card_id: id })).body.card.pages, ["The web search is off"]);
  assert.equal(t.web.requests.length, 5);
});

test("a question soon after another may be about it, also when the card is gone", async () => {
  const t = await setup();
  t.web.answers.deepseek = wrote(WHO.answered);
  await t.say(WHO.asked);
  await t.lit();
  t.pass(4 * 60_000);
  inTwo(t, wrote("Where did Mary Kedge study?"));
  await t.say("where did she study");
  assert.equal((await t.lit())!.title, "Where did Mary Kedge study?");
  t.pass(6 * 60_000);
  const { length } = t.web.requests;
  await t.say("When is high water?");
  await t.lit();
  assert.equal(t.web.requests.length, length + 2, "later it is something new, and costs no more than that");
  assert.equal(t.web.requests[length].body.query, "When is high water?");
});

test("looks up the words as they are when nothing better comes back, and says so when that fails", async () => {
  const t = await setup();
  await t.say("When is high water?");
  await t.lit();
  inTwo(t, wrote(" "));
  await t.say("and tomorrow?");
  assert.equal((await t.lit())!.title, "and tomorrow?");
  inTwo(t, () => new Response("", { status: 500 }));
  await t.say("and then?");
  assert.match((await t.lit())!.pages.join(" "), /^The web search failed: DeepSeek error 500/);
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
  assert.deepEqual([card.pages, card.title], [["- Milk"], "To-do list"]);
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

test("stops for the day at the limit it shares with the to-do list", async () => {
  const t = await setup();
  await t.db.query("insert into usage (day, calls, input, cached, output) values ('2026-01-15', 1, $1, 0, 0)", [TOKENS_A_DAY - 1]);
  await t.say("one more");
  assert.deepEqual((await t.lit())!.pages, ["At 23:40."]);
  await t.say("too many");
  assert.deepEqual((await t.lit())!.pages, ["The web search is done for today"]);
  assert.equal(t.web.requests.length, 2);
});
