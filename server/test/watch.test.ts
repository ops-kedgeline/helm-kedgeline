import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { CONTROLS_DEFAULT, ICON, WATCH_DEFAULT, barParts, offsetMinutes } from "../../shared/contract.ts";
import { prepare } from "../src/db.ts";
import { HOUR, setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
/** What counts while taps are switched off, as they are at first. */
const NO_TAPS = { ...CONTROLS_DEFAULT, tap: "none", double_tap: "none", triple_tap: "none" };
const look = async (t: T, body: object = {}) => (await t.device("POST", "/v1/device/watch", body)).body;

test("the watch has the time and counts what waits, without using it up", async () => {
  const t = await setup();
  assert.deepEqual(await look(t, { battery: 64 }), {
    show: WATCH_DEFAULT, utc: Date.parse("2026-01-15T12:00:00Z") / 1000, offset_min: 0, questions: 0, cards: 0, battery: 64, talk: true, controls: NO_TAPS,
  });
  await t.card(); // held
  await t.card({ text: "Other", ttl_s: 60 });
  const ask = await t.ask(); // on its way by itself, so it is not waiting for a press
  assert.deepEqual([(await look(t)).questions, (await look(t)).cards], [0, 2]);
  await t.event({ type: "delivered", card_id: ask.id });
  assert.equal((await look(t)).questions, 1);
  t.pass(HOUR / 2); // one card is gone by itself
  const watch = await look(t);
  assert.deepEqual([watch.questions, watch.cards, watch.battery], [1, 1, 64]);
  assert.deepEqual(barParts(watch), ["12:30", `${ICON.battery}64  ${ICON.mail}2`]);
  assert.equal((await t.glance()).card.id, ask.id, "a further press still finds it");
  const { device } = (await t.api("GET", "/v1/status")).body;
  assert.deepEqual(device, { last_seen_at: "2026-01-15T12:30:00.000Z", battery: 64 });
  const { entries } = (await t.api("GET", "/v1/log")).body;
  assert.equal(entries.filter((entry: { what: string }) => entry.what === "watch").length, 0, "looking at the time is not worth a line");
});

test("saves what the watch shows, and writes it down", async () => {
  const t = await setup("2026-07-01T12:00:00Z");
  assert.deepEqual((await t.api("GET", "/v1/watch")).body, WATCH_DEFAULT);
  const show = { ...WATCH_DEFAULT, hours24: false, battery: false, timezone: "America/New_York" };
  assert.deepEqual(await t.api("PUT", "/v1/watch", show), { status: 200, body: show });
  assert.deepEqual((await t.api("GET", "/v1/watch")).body, show);
  const watch = await look(t);
  assert.deepEqual([watch.show, watch.offset_min], [show, -240]);
  assert.deepEqual((await t.api("POST", "/v1/drill/watch", {})).body, watch, "the same for the practice glasses");
  assert.equal((await t.api("GET", "/v1/log")).body.entries[0].what, "watch");
});

test("refuses a watch that shows nothing, or makes no sense", async () => {
  const t = await setup();
  const { hours24, ...missing } = WATCH_DEFAULT;
  const wrong: [object, RegExp][] = [
    [{ ...WATCH_DEFAULT, time: false, battery: false, waiting: false }, /at least one/],
    [{ ...WATCH_DEFAULT, timezone: "Mars/Base" }, /Europe\/London/],
    [{ ...WATCH_DEFAULT, seconds: true }, /seconds/],
    [missing, /hours24/],
    [{ ...WATCH_DEFAULT, controls: { ...CONTROLS_DEFAULT, hold: "back", tap: "speak" } }, /Taps can't answer questions/],
    [{ ...WATCH_DEFAULT, controls: { ...CONTROLS_DEFAULT, press: "none" } }, /go to the next one/],
    [{ ...WATCH_DEFAULT, controls: { ...CONTROLS_DEFAULT, press: "jump" } }, /press/],
    [{ ...WATCH_DEFAULT, controls: { press: "next", hold: "speak" } }, /double_press/],
  ];
  for (const [body, reason] of wrong) {
    const { status, body: answer } = await t.api("PUT", "/v1/watch", body);
    assert.equal(status, 422);
    assert.match(answer.error, reason);
  }
  assert.deepEqual((await t.api("GET", "/v1/watch")).body, WATCH_DEFAULT);
  assert.equal((await t.device("POST", "/v1/device/watch", { battery: 101 })).status, 422);
  assert.equal((await t.api("POST", "/v1/device/watch", {})).status, 401);
  assert.equal((await t.device("PUT", "/v1/watch", WATCH_DEFAULT)).status, 401);
  assert.equal((await t.glance(randomUUID())).kind, "empty");
});

test("knows each time zone's offset, in summer and winter", () => {
  const winter = new Date("2026-01-15T12:00:00Z");
  const summer = new Date("2026-07-15T12:00:00Z");
  for (const [zone, inWinter, inSummer] of [["UTC", 0, 0], ["Europe/London", 0, 60], ["America/St_Johns", -210, -150], ["Asia/Kathmandu", 345, 345]] as const) {
    assert.deepEqual([offsetMinutes(zone, winter), offsetMinutes(zone, summer)], [inWinter, inSummer], zone);
  }
});

test("those who could choose the date get the whole bar, once", async () => {
  const t = await setup();
  const settings = async () => (await t.api("GET", "/v1/watch")).body;
  await t.db.query("update state set watch = $1", [JSON.stringify({ ...WATCH_DEFAULT, hours24: false, battery: false, waiting: false, date: true })]);
  await prepare(t.db);
  assert.deepEqual(await settings(), { ...WATCH_DEFAULT, hours24: false });
  await t.api("PUT", "/v1/watch", { ...WATCH_DEFAULT, battery: false });
  await prepare(t.db);
  assert.equal((await settings()).battery, false, "a later choice stays");
});

test("a setting that is newer than what was saved has its default", async () => {
  const t = await setup();
  const { chime, ...saved } = { ...WATCH_DEFAULT, hours24: false };
  await t.db.query("update state set watch = $1", [JSON.stringify(saved)]);
  assert.deepEqual((await t.api("GET", "/v1/watch")).body, { ...saved, chime });
  assert.deepEqual((await t.device("POST", "/v1/device/watch", { battery: 64 })).body.show, { ...saved, chime });
});

test("the wearer chooses what each press and tap does, and taps only count while they are on", async () => {
  const t = await setup();
  const controls = { press: "speak", hold: "back", double_press: "next", tap: "next", double_tap: "speak", triple_tap: "none" };
  assert.equal((await t.api("PUT", "/v1/watch", { ...WATCH_DEFAULT, controls })).status, 200);
  const now = async () => [(await look(t)).controls, (await t.api("GET", "/v1/status")).body.controls];
  const without = { ...controls, tap: "none", double_tap: "none", triple_tap: "none" };
  assert.deepEqual(await now(), [without, without]);
  assert.deepEqual((await look(t)).show.controls, controls, "the choice is kept");
  await t.api("PUT", "/v1/features", { feature: "taps", on: true });
  assert.deepEqual(await now(), [controls, controls]);
});
