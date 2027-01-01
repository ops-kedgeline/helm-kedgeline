// The screen by itself, with a made-up module: this is all that a new one needs.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { INFO_BAR_DEFAULT, isQuestion, pagesOf, toScreen } from "../../shared/contract.ts";
import type { Module, Reaction } from "../src/modules/module.ts";
import { Responses } from "../src/responses.ts";
import { Screen } from "../src/screen.ts";
import { Turns } from "../src/turns.ts";
import { setup } from "./helper.ts";

async function withModule(respond: Module["respond"]) {
  const { db } = await setup();
  const turns = new Turns(db, () => new Date("2026-01-15T12:00:00Z"));
  const screen = new Screen(turns, new Responses(turns));
  // It borrows the name of one that starts switched on
  screen.add({ id: "webhooks", opensOn: /^timer/i, open: async () => ({ source: "Timer", text: "How long?", options: ["5 min", "10 min"] }), respond });
  const next = () => screen.next(0, new AbortController().signal);
  return { screen, next };
}

test("a module publishes, gets the response with its context, and can answer with a card", async () => {
  const got: Reaction[] = [];
  const { screen, next } = await withModule(async (_turn, reaction) => {
    got.push(reaction);
    if (reaction.option) return { source: "Timer", text: `Set: ${reaction.option}` };
  });
  const { card } = await screen.publish("webhooks", { source: "Timer", text: "Tea is ready", options: ["OK", "Again"], context: { minutes: 5 } });
  assert.deepEqual(await next(), { id: card.id, pages: ["Tea is ready"], side: ["Timer", "12:00"], options: ["OK", "Again"], confirm: false, loops: false });
  const reply = await screen.event({ event_id: "1", type: "answer", card_id: card.id, option: 1 });
  assert.deepEqual([reply.applied, reply.card?.pages, reply.card?.options], [true, ["Set: Again"], []]);
  assert.deepEqual([got[0].option, got[0].text, got[0].card.context], ["Again", null, { minutes: 5 }]);
  await screen.event({ event_id: "2", type: "said", card_id: card.id, page: 2, text: "Longer" });
  assert.deepEqual([got[1].option, got[1].text, got[1].page], [null, "Longer", 2]);
  assert.deepEqual(await screen.event({ event_id: "1", type: "answer", card_id: card.id, option: 1 }), { ...reply, applied: false }, "a retry gets the same card");
  assert.equal(got.length, 2);
});

test("a module opens on its own word, lit whatever the gate says, and that is not used up twice", async () => {
  const { screen, next } = await withModule(async () => {});
  const { card } = await screen.event({ event_id: "1", type: "said", text: "Timer please" });
  assert.deepEqual([card!.pages, card!.options], [["How long?"], ["5 min", "10 min"]]);
  assert.equal(await next(), null, "it was given out already");
  assert.equal((await screen.get(card!.id!, 0, new AbortController().signal)).status, "delivered");
});

test("a module that fails leaves the question open, so that the glasses can send the answer again", async () => {
  let broken = true;
  const { screen } = await withModule(async () => {
    if (broken) throw new Error("away");
  });
  const { card } = await screen.publish("webhooks", { source: "Timer", text: "Now?", options: ["Yes"] });
  const event = { event_id: "1", type: "answer", card_id: card.id, option: 0 } as const;
  await assert.rejects(screen.event(event), /away/);
  assert.equal((await screen.get(card.id, 0, new AbortController().signal)).status, "queued");
  broken = false;
  assert.deepEqual(await screen.event(event), { applied: true });
});

test("long text has pages, and only a list goes round", async () => {
  const t = await setup();
  const long = await t.card({ text: [..."abcdefghijk"].join("\n"), urgency: "high" });
  assert.deepEqual(pagesOf(long), ["a\nb\nc\nd\ne\nf\ng\nh\ni", "j\nk"]);
  assert.deepEqual((await t.next())!.pages, pagesOf(long));
  const own = toScreen({ ...long, pages: ["one", "two"] }, INFO_BAR_DEFAULT);
  assert.deepEqual([own.pages, own.loops, toScreen(long, INFO_BAR_DEFAULT).loops], [["one", "two"], true, false]);
  assert.deepEqual([isQuestion(long), isQuestion(await t.ask())], [false, true]);
});

test("a card says when it came on the wearer's clock", async () => {
  const t = await setup();
  await t.api("PUT", "/v1/info-bar", { ...INFO_BAR_DEFAULT, hours24: false, timezone: "America/New_York" });
  await t.card({ source: "github" });
  assert.deepEqual((await t.glance())!.side, ["github", "7:00"]);
  await t.card({ source: "github", urgency: "high" });
  assert.deepEqual((await t.next())!.side, ["github", "7:00"]);
});

test("what an agent keeps with a card comes back as it was", async () => {
  const t = await setup();
  for (const context of [{ a: [1, null, "x"] }, "text", 0, false, [], null]) {
    const card = await t.card({ context });
    assert.deepEqual(card.context, context, JSON.stringify(context));
    await t.say("ok", { card_id: card.id, event_id: randomUUID() });
    assert.deepEqual((await t.heard("test"))!.context, context);
  }
});
