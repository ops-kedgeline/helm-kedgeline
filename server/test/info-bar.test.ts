import assert from "node:assert/strict";
import { test } from "node:test";
import { COMING_MAX, barParts, offsetMinutes } from "../../shared/contract.ts";
import { HOUR, setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const look = async (t: T, body: object = {}) => (await t.device("POST", "/v1/device/info-bar", body)).body;

test("the info bar has the time and counts what waits, without using it up", async () => {
  const t = await setup();
  assert.deepEqual(await look(t, { battery: 64 }), {
    hours24: true, utc: Date.parse("2026-01-15T12:00:00Z") / 1000, offset_min: 0, questions: 0, cards: 0, coming: [], battery: 64, talk: true, menu: [{ id: "agents", name: "Agents", asks: true }], clock: true,
  });
  await t.card(); // held
  await t.card({ text: "Other", ttl_s: 60 });
  const ask = await t.ask(); // on its way by itself, so it is not waiting for a press
  assert.deepEqual([(await look(t)).questions, (await look(t)).cards], [0, 2]);
  await t.event({ type: "delivered", card_id: ask.id });
  assert.equal((await look(t)).questions, 1);
  t.pass(HOUR / 2); // one card is gone by itself
  const infoBar = await look(t);
  assert.deepEqual([infoBar.questions, infoBar.cards, infoBar.battery], [1, 1, 64]);
  assert.deepEqual(barParts(infoBar), { time: "12:30", battery: "64" });
  assert.equal((await t.glance())!.id, ask.id, "a further press still finds it");
  const { device } = (await t.api("GET", "/v1/status")).body;
  assert.deepEqual(device, { last_seen_at: "2026-01-15T12:30:00.000Z", battery: 64 });
  const { entries } = (await t.api("GET", "/v1/log")).body;
  assert.deepEqual(entries.map(({ what }: { what: string }) => what), ["looked", "expired", "shown", "arrived", "arrived", "arrived"], "looking at the time is not worth a line");
});

test("names what waits in the order that Next brings it, the first few of them", async () => {
  const t = await setup();
  for (const [source, urgency] of [["old", "normal"], ["new", "normal"], ["loud", "high"]]) await t.card({ source, urgency });
  for (const source of ["first", "second"]) await t.event({ type: "later", card_id: (await t.ask({ source })).id });
  const { coming } = await look(t);
  assert.deepEqual(coming.map(({ title }: { title: string }) => title).slice(0, 2), ["first", "second"]);
  const seen: string[] = [];
  for (const { id, title } of coming) {
    const card = (await t.glance(undefined, seen))!;
    assert.deepEqual([card.id, card.title], [id, title]);
    if (card.options.length) seen.push(card.id!);
  }
  assert.equal(await t.glance(undefined, seen), null);
  for (let i = 0; i < COMING_MAX + 2; i++) await t.card({ text: `Card ${i}` });
  const many = await look(t);
  assert.deepEqual([many.coming.length, many.questions + many.cards], [COMING_MAX, COMING_MAX + 4]);
});

test("shows the time as whoever asks reads it, and remembers that", async () => {
  const t = await setup("2026-07-01T12:00:00Z");
  const asked = await look(t, { timezone: "America/New_York", hours24: false });
  assert.deepEqual([asked.hours24, asked.offset_min, barParts(asked)], [false, -240, { time: "8:00", battery: "" }]);
  const again = await look(t);
  assert.deepEqual([again.hours24, again.offset_min], [false, -240]);
  const half = await look(t, { hours24: true });
  assert.deepEqual([half.hours24, half.offset_min], [true, -240]);
});

test("what was saved by an older version still counts, and its other settings don't", async () => {
  const t = await setup("2026-07-01T12:00:00Z");
  await t.db.query("update state set info_bar = $1", [JSON.stringify({ time: false, battery: false, hours24: false, chime: true, timezone: "America/Chicago" })]);
  const infoBar = await look(t, { battery: 20 });
  assert.deepEqual([infoBar.hours24, infoBar.offset_min, infoBar.show], [false, -300, undefined]);
  assert.deepEqual(barParts(infoBar), { time: "7:00", battery: "20" });
  assert.deepEqual((await t.db.query<{ info_bar: object }>("select info_bar from state")).rows[0].info_bar, { timezone: "America/Chicago", hours24: false });
});

test("the clock's switch goes along with it", async () => {
  const t = await setup();
  await t.flip("clock", false);
  assert.equal((await look(t)).clock, false);
});

test("refuses what makes no sense, and strangers", async () => {
  const t = await setup();
  for (const [body, reason] of [[{ battery: 101 }, /battery/], [{ timezone: "Mars/Base" }, /Europe\/London/], [{ hours24: "yes" }, /hours24/]] as const) {
    const { status, body: answer } = await t.device("POST", "/v1/device/info-bar", body);
    assert.equal(status, 422);
    assert.match(answer.error, reason);
  }
  assert.equal((await t.remote("POST", "/v1/device/info-bar", {})).status, 401);
});

test("knows each time zone's offset, in summer and winter", () => {
  const winter = new Date("2026-01-15T12:00:00Z");
  const summer = new Date("2026-07-15T12:00:00Z");
  for (const [zone, inWinter, inSummer] of [["UTC", 0, 0], ["Europe/London", 0, 60], ["America/St_Johns", -210, -150], ["Asia/Kathmandu", 345, 345]] as const) {
    assert.deepEqual([offsetMinutes(zone, winter), offsetMinutes(zone, summer)], [inWinter, inSummer], zone);
  }
});
