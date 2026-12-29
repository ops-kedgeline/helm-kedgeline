// The screen by itself, with a made-up module: this is all that a new one needs.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { PAGE_LINES, isQuestion, optionRows, pagesOf, toScreen, type Card } from "../../shared/contract.ts";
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
  assert.deepEqual(await next(), { id: card.id, pages: ["Tea is ready"], options: ["OK", "Again"], rows: [1, 1], confirm: false, loops: false });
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

test("a question and its options share the screen by how long they are", () => {
  const [short, wide] = [["Yes", "No", "Later"], ["Ship it", "Wait", "Ask later"]];
  assert.deepEqual([1, 6, 7, 8, 9].map((lines) => optionRows(short, lines)), [[1, 1, 1], [1, 1, 1], [2, 1], [3], [3]]);
  assert.deepEqual([6, 7].map((lines) => optionRows(wide, lines)), [[1, 1, 1], [2, 1]]);
  assert.equal(optionRows(wide, PAGE_LINES).length, 2, "never wider than the line");
  assert.deepEqual([7, 8].map((lines) => optionRows(["Yes", "No"], lines)), [[1, 1], [2]]);
  assert.deepEqual([optionRows([], 10), optionRows(["OK"], 9)], [[], [1]]);
  assert.deepEqual(optionRows(["x".repeat(18), "y".repeat(18), "z".repeat(18)], 9), [1, 1, 1]);
  const pages = (lines: number, options: string[]) => pagesOf({ text: Array(lines).fill("x").join("\n"), pages: null, options }).map((page) => page.split("\n").length);
  assert.deepEqual([8, 9, 10, 11, 17, 18, 26, 27].map((lines) => pages(lines, short)), [[8], [8, 2], [9, 2], [10, 2], [10, 8], [10, 8, 2], [10, 10, 8], [10, 10, 8, 2]]);
  for (let lines = 1; lines < 40; lines++) for (const options of [["OK"], short, wide]) {
    const text = Array.from({ length: lines }, (_, i) => `${i}`).join("\n");
    const card = toScreen({ text, options, pages: null } as unknown as Card);
    const last = card.pages.at(-1)!.split("\n");
    assert.ok(last.length + card.rows.length < PAGE_LINES && last.length >= Math.min(lines, 2), "a line stays free for “Next card”");
    assert.equal(card.rows.reduce((sum, count) => sum + count, 0), options.length);
    assert.equal(card.pages.flatMap((page) => page.split("\n")).filter((line) => !line.includes("/")).join("\n"), text, "nothing is lost");
  }
});

test("long text has pages with a number, a question has its options on the last", async () => {
  const t = await setup();
  const long = await t.card({ text: [..."abcdefghijk"].join("\n"), urgency: "high" });
  assert.deepEqual(pagesOf(long), ["a\nb\nc\nd\ne\nf\ng\nh\ni\n1/2", "j\nk\n2/2"]);
  assert.deepEqual((await t.next())!.pages, pagesOf(long));
  const full = [..."abcdefghij"].join("\n");
  assert.deepEqual(pagesOf(await t.card({ text: full })), [full], "a full page needs no number");
  assert.equal([..."abcdefghij"].length, PAGE_LINES);
  const own = { ...long, pages: ["one", "two"] } as Card;
  assert.deepEqual([toScreen(own).pages, toScreen(own).loops, toScreen(long).loops], [["one", "two"], true, false]);
  assert.deepEqual([isQuestion(long), isQuestion(await t.ask())], [false, true]);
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
