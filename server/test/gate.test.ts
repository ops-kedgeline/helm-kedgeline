import assert from "node:assert/strict";
import { test } from "node:test";
import { LIT_PER_HOUR } from "../../shared/contract.ts";
import { HOUR, MINUTE, setup } from "./helper.ts";

test("questions and what is urgent light up, the rest waits", async () => {
  const t = await setup();
  assert.equal((await t.ask({ urgency: "low" })).status, "queued");
  assert.equal((await t.card({ urgency: "high" })).status, "queued");
  const normal = await t.card();
  assert.equal(normal.status, "held");
  assert.equal(normal.gate_reason, "held: not urgent");
  assert.equal((await t.card({ urgency: "low" })).status, "held");
});

test("only so many light up in an hour, except urgent questions, and then there is room again", async () => {
  const t = await setup();
  for (let i = 1; i < LIT_PER_HOUR; i++) assert.equal((await t.card({ urgency: "high" })).status, "queued");
  t.pass(30 * MINUTE);
  assert.equal((await t.ask({ urgency: "high" })).status, "queued");
  const late = [await t.ask(), await t.card({ urgency: "high" })];
  assert.deepEqual(late.map(({ status, gate_reason }) => [status, gate_reason]), Array(2).fill(["held", `held: already ${LIT_PER_HOUR} in the last hour`]));
  assert.equal((await t.ask({ urgency: "high" })).status, "queued");
  assert.equal((await t.api("GET", "/v1/status")).body.now_last_hour, LIT_PER_HOUR + 1);
  t.pass(31 * MINUTE);
  assert.equal((await t.ask()).status, "queued");
});

test("cards sent at the same moment cannot slip past the cap", async () => {
  const t = await setup();
  const cards = await Promise.all(Array.from({ length: 25 }, () => t.card({ urgency: "high" })));
  assert.equal(cards.filter((c) => c.status === "queued").length, LIT_PER_HOUR);
});

test("a repeat within 10 minutes, or of an open card, is merged", async () => {
  const t = await setup();
  const post = (fields: object) =>
    t.api("POST", "/v1/cards", { text: "50%", source: "ci", dedupe_key: "build", urgency: "high", ...fields });
  const first = await post({});
  assert.equal(first.status, 201);
  const second = await post({ text: "60%" });
  assert.equal(second.status, 200);
  assert.deepEqual([second.body.id, second.body.repeats, second.body.text], [first.body.id, 1, "60%"]);
  assert.equal((await post({ source: "other" })).status, 201, "another source is another card");

  t.pass(2 * HOUR);
  assert.equal((await post({})).body.id, first.body.id, "still open, so still merged");
  await t.event({ type: "delivered", card_id: first.body.id });
  const later = await post({});
  assert.notEqual(later.body.id, first.body.id, "closed and old, so a new card");
  await t.event({ type: "delivered", card_id: later.body.id });
  t.pass(9 * MINUTE);
  assert.equal((await post({})).body.id, later.body.id, "closed but recent");
  t.pass(2 * MINUTE);
  assert.equal((await post({})).status, 201);
});

test("repeats sent at the same moment make one card", async () => {
  const t = await setup();
  const cards = await Promise.all(Array.from({ length: 20 }, () => t.card({ dedupe_key: "same" })));
  assert.equal(new Set(cards.map((c) => c.id)).size, 1);
  assert.equal((await t.read(cards[0].id)).repeats, 19);
});
