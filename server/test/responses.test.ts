// What the wearer chooses and says goes back to whoever published the card, together with its context.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { SECOND, setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const choose = (t: T, card_id: string, option = 0) => t.event({ type: "answer", card_id, option });

test("an agent hears each response once, oldest first, with the card and its context", async () => {
  const t = await setup();
  const card = await t.card({ text: "Build failed", body: "Test 12", source: "ci", context: { run: 7 } });
  const event_id = randomUUID();
  for (let i = 0; i < 2; i++) await t.say(" Try it again ", { card_id: card.id, event_id }); // a retry
  t.pass(SECOND);
  const ask = await t.ask({ source: "ci", context: ["a", 1] });
  await choose(t, ask.id, 1);
  assert.equal((await t.api("POST", "/v1/drill/events", { type: "said", text: "Helm, what is next today?", event_id: randomUUID() })).status, 200);

  const first = await t.heard("ci");
  assert.deepEqual({ ...first, id: "" }, {
    id: "", created_at: "2026-01-15T12:00:00.000Z", text: "Try it again", option: null, context: { run: 7 },
    card: { id: card.id, module: "agents", source: "ci", text: "Build failed", body: "Test 12" },
  });
  const second = await t.heard("ci");
  assert.deepEqual([second!.option, second!.text, second!.card!.id, second!.context], ["No", null, ask.id, ["a", 1]]);
  const third = await t.heard("ci");
  assert.deepEqual([third!.text, third!.card, third!.context], ["what is next today?", null, null]);
  assert.equal(await t.heard("ci"), null);

  const { entries } = (await t.api("GET", "/v1/log")).body;
  assert.deepEqual(entries.filter((e: any) => e.what === "said").map((e: any) => [e.note, e.card?.id ?? null, e.drill]), [
    ["what is next today?", null, true],
    ["Try it again", card.id, false],
  ]);
});

test("an agent gets what is about its own cards, and nobody else's", async () => {
  const t = await setup();
  const mine = await t.ask({ source: "deploy" });
  await choose(t, mine.id);
  await t.say("Why?", { card_id: (await t.card({ source: "ci" })).id });
  assert.equal(await t.heard("nosy"), null);
  assert.equal((await t.heard("ci"))!.text, "Why?");
  assert.equal(await t.heard("ci"), null);
  assert.equal((await t.heard("deploy"))!.option, "Yes");
  assert.equal((await t.api("GET", "/v1/responses/next")).status, 400, "it has to say who it is");
});

test("an answer that the agent looked up itself does not come a second time", async () => {
  const t = await setup();
  const [read, unread] = [await t.ask({ source: "a" }), await t.ask({ source: "a" })];
  await t.say("Hm", { card_id: read.id });
  for (const { id } of [read, unread]) await t.api("POST", `/v1/cards/${id}/answer`, { option: 1 });
  assert.equal((await t.read(read.id)).answer, 1);
  assert.equal((await t.heard("a"))!.text, "Hm", "only the answer was collected, not the words");
  assert.equal((await t.heard("a"))!.card!.id, unread.id);
  assert.equal(await t.heard("a"), null);
});

test("words reach an agent that is listening, and only one of two", async () => {
  const t = await setup();
  const waiting = [t.heard("a", 5), t.heard("b", 1)];
  await new Promise((resolve) => setTimeout(resolve, 50));
  await t.say("helm Hello");
  const got = (await Promise.all(waiting)).filter(Boolean);
  assert.deepEqual(got.map((response) => response!.text), ["Hello"]);
});

test("refuses empty, long and misplaced words, and all of them while agents are switched off", async () => {
  const t = await setup();
  assert.equal((await t.say("  ")).status, 422);
  assert.equal((await t.say("a".repeat(501))).status, 422);
  assert.equal((await t.say("Hi", { card_id: "nope" })).status, 404);
  assert.equal((await t.say("Hi", { page: -1 })).status, 422);
  assert.equal((await t.device("GET", "/v1/responses/next?source=a")).status, 401);
  await t.flip("agents", false);
  const refused = await t.say("Hi");
  assert.deepEqual([refused.status, refused.body.error], [403, "Everything that listens is switched off in Helm."]);
  assert.equal((await t.api("GET", "/v1/responses/next?source=a")).status, 403);
  assert.equal((await t.device("POST", "/v1/device/info-bar", {})).body.talk, false);
});

test("a question can still be answered while agents are off, and the answer waits for its agent", async () => {
  const t = await setup();
  const ask = await t.ask({ source: "a" });
  await t.flip("agents", false);
  assert.deepEqual((await choose(t, ask.id)).body, { applied: true });
  await t.flip("agents", true);
  assert.equal((await t.heard("a"))!.option, "Yes");
});
