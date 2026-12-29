import assert from "node:assert/strict";
import { test } from "node:test";
import { isQuiet } from "../src/gate.ts";
import { HOUR, MINUTE, setup } from "./helper.ts";

test("with no rules: asks and high go now, the rest is held", async () => {
  const t = await setup();
  assert.equal((await t.ask({ urgency: "low" })).status, "queued");
  assert.equal((await t.card({ urgency: "high" })).status, "queued");
  const normal = await t.card();
  assert.equal(normal.status, "held");
  assert.equal(normal.gate_reason, "held: not urgent");
  assert.equal((await t.card({ urgency: "low" })).status, "held");
});

test("the first matching rule decides, and every condition must match", async () => {
  const t = await setup();
  await t.gate({
    rules: [
      { source: "GitHub", contains: "FAILED", action: "now" },
      { source: "github", action: "drop" },
      { urgency: "high", action: "hold" },
    ],
  });
  const failed = await t.card({ source: "github", text: "Build failed" });
  assert.deepEqual([failed.status, failed.gate_reason], ["queued", "now: rule 1"]);
  const dropped = await t.card({ source: "GITHUB", text: "Star added" });
  assert.deepEqual([dropped.status, dropped.gate_reason], ["dropped", "dropped: rule 2"]);
  assert.equal((await t.read(dropped.id)).status, "dropped", "kept in history");
  assert.equal((await t.card({ urgency: "high" })).gate_reason, "held: rule 3");
  assert.equal((await t.card({ source: "other", text: "failed" })).gate_reason, "held: not urgent");
});

test("contains looks in the body and in text that was cut off", async () => {
  const t = await setup();
  await t.gate({ rules: [{ contains: "needle", action: "now" }] });
  assert.equal((await t.card({ body: "a Needle here" })).status, "queued");
  assert.equal((await t.card({ text: "hay ".repeat(50) + "needle", body: "x" })).status, "queued");
  assert.equal((await t.card({ text: "hay" })).status, "held");
});

test("drop on an ask means hold", async () => {
  const t = await setup();
  await t.gate({ rules: [{ action: "drop" }] });
  assert.equal((await t.card()).status, "dropped");
  const ask = await t.ask({ urgency: "high" });
  assert.deepEqual([ask.status, ask.gate_reason], ["held", "held: rule 1 (questions are never dropped)"]);
});

test("quiet hours across midnight, in a timezone", async () => {
  const quiet = { start: "22:00", end: "07:00", timezone: "America/New_York" }; // UTC-5 in January, UTC-4 in July
  const at = (utc: string) => isQuiet(quiet, new Date(utc));
  assert.equal(at("2026-01-16T02:59:00Z"), false); // 21:59
  assert.equal(at("2026-01-16T03:00:00Z"), true); // 22:00
  assert.equal(at("2026-01-16T05:00:00Z"), true); // 00:00
  assert.equal(at("2026-01-16T11:59:00Z"), true); // 06:59
  assert.equal(at("2026-01-16T12:00:00Z"), false); // 07:00
  assert.equal(at("2026-07-16T02:00:00Z"), true); // 22:00 in summer time
  assert.equal(at("2026-07-16T11:00:00Z"), false);

  const daytime = { start: "09:00", end: "17:00", timezone: "Asia/Kolkata" }; // UTC+5:30
  assert.equal(isQuiet(daytime, new Date("2026-01-16T03:29:00Z")), false);
  assert.equal(isQuiet(daytime, new Date("2026-01-16T03:30:00Z")), true);
  assert.equal(isQuiet(daytime, new Date("2026-01-16T11:30:00Z")), false);

  const t = await setup("2026-01-16T04:00:00Z"); // 23:00 in New York
  await t.gate({ quiet, rules: [{ contains: "vip", action: "now" }] });
  assert.equal((await t.ask()).gate_reason, "held: quiet hours");
  assert.equal((await t.card({ text: "vip" })).status, "held", "a now rule does not beat quiet hours");
  assert.equal((await t.card({ urgency: "high" })).status, "held", "only high asks do");
  assert.equal((await t.ask({ urgency: "high" })).status, "queued");
  t.pass(8 * HOUR); // 07:00
  assert.equal((await t.ask()).status, "queued");
});

test("the hourly cap holds the rest, except high asks, and frees up after an hour", async () => {
  const t = await setup();
  await t.gate({ max_now_per_hour: 2 });
  assert.equal((await t.card({ urgency: "high" })).status, "queued");
  t.pass(30 * MINUTE);
  assert.equal((await t.ask({ urgency: "high" })).status, "queued");
  assert.equal((await t.ask()).gate_reason, "held: already 2 in the last hour");
  assert.equal((await t.ask({ urgency: "high" })).status, "queued");
  assert.equal((await t.api("GET", "/v1/status")).body.now_last_hour, 3);
  t.pass(61 * MINUTE);
  assert.equal((await t.ask()).status, "queued");
});

test("cards sent at the same moment cannot slip past the cap", async () => {
  const t = await setup();
  await t.gate({ max_now_per_hour: 5 });
  const cards = await Promise.all(Array.from({ length: 25 }, () => t.card({ urgency: "high" })));
  assert.equal(cards.filter((c) => c.status === "queued").length, 5);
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

test("gate settings are read back, and bad ones are refused", async () => {
  const t = await setup();
  assert.deepEqual((await t.api("GET", "/v1/gate")).body, { rules: [], quiet: null, max_now_per_hour: 12 });
  const settings = {
    rules: [{ source: "x", action: "drop" }],
    quiet: { start: "22:00", end: "07:00", timezone: "Europe/London" },
    max_now_per_hour: 3,
  };
  assert.deepEqual((await t.api("PUT", "/v1/gate", settings)).body, settings);
  assert.deepEqual((await t.api("GET", "/v1/gate")).body, settings);
  for (const bad of [
    { rules: [{ sorce: "typo", action: "drop" }] },
    { quiet: { start: "22:00", end: "07:00", timezone: "Mars/Base" } },
    { quiet: { start: "25:00", end: "07:00", timezone: "UTC" } },
    { quiet: { start: "07:00", end: "07:00", timezone: "UTC" } },
    { max_now_per_hour: -1 },
  ])
    assert.equal((await t.gate(bad)).status, 422, JSON.stringify(bad));
  assert.deepEqual((await t.api("GET", "/v1/gate")).body, settings);
});
