import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { CONTROLS_DEFAULT, ICON, INFO_BAR_DEFAULT, barParts, offsetMinutes } from "../../shared/contract.ts";
import { prepare } from "../src/db.ts";
import { HOUR, setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
/** What counts while taps are switched off, as they are at first. */
const NO_TAPS = { ...CONTROLS_DEFAULT, tap: "none", double_tap: "none", triple_tap: "none" };
const look = async (t: T, body: object = {}) => (await t.device("POST", "/v1/device/info-bar", body)).body;

test("the info bar has the time and counts what waits, without using it up", async () => {
  const t = await setup();
  assert.deepEqual(await look(t, { battery: 64 }), {
    show: INFO_BAR_DEFAULT, utc: Date.parse("2026-01-15T12:00:00Z") / 1000, offset_min: 0, questions: 0, cards: 0, battery: 64, talk: true, controls: NO_TAPS,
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
  assert.deepEqual(barParts(infoBar), ["12:30", `${ICON.battery}64  ${ICON.mail}2`]);
  assert.equal((await t.glance()).card.id, ask.id, "a further press still finds it");
  const { device } = (await t.api("GET", "/v1/status")).body;
  assert.deepEqual(device, { last_seen_at: "2026-01-15T12:30:00.000Z", battery: 64 });
  const { entries } = (await t.api("GET", "/v1/log")).body;
  assert.equal(entries.filter((entry: { what: string }) => entry.what === "info-bar").length, 0, "looking at the time is not worth a line");
});

test("saves what the info bar shows, and writes it down", async () => {
  const t = await setup("2026-07-01T12:00:00Z");
  assert.deepEqual((await t.api("GET", "/v1/info-bar")).body, INFO_BAR_DEFAULT);
  const show = { ...INFO_BAR_DEFAULT, hours24: false, battery: false, timezone: "America/New_York" };
  assert.deepEqual(await t.api("PUT", "/v1/info-bar", show), { status: 200, body: show });
  assert.deepEqual((await t.api("GET", "/v1/info-bar")).body, show);
  const infoBar = await look(t);
  assert.deepEqual([infoBar.show, infoBar.offset_min], [show, -240]);
  assert.deepEqual((await t.api("POST", "/v1/drill/info-bar", {})).body, infoBar, "the same for the practice glasses");
  assert.equal((await t.api("GET", "/v1/log")).body.entries[0].what, "info-bar");
});

test("refuses an info bar that shows nothing, or makes no sense", async () => {
  const t = await setup();
  const { hours24, ...missing } = INFO_BAR_DEFAULT;
  const wrong: [object, RegExp][] = [
    [{ ...INFO_BAR_DEFAULT, time: false, battery: false, waiting: false }, /at least one/],
    [{ ...INFO_BAR_DEFAULT, timezone: "Mars/Base" }, /Europe\/London/],
    [{ ...INFO_BAR_DEFAULT, seconds: true }, /seconds/],
    [missing, /hours24/],
    [{ ...INFO_BAR_DEFAULT, controls: { ...CONTROLS_DEFAULT, hold: "back", tap: "speak" } }, /Taps can't answer questions/],
    [{ ...INFO_BAR_DEFAULT, controls: { ...CONTROLS_DEFAULT, press: "none" } }, /go to the next one/],
    [{ ...INFO_BAR_DEFAULT, controls: { ...CONTROLS_DEFAULT, press: "jump" } }, /press/],
    [{ ...INFO_BAR_DEFAULT, controls: { press: "next", hold: "speak" } }, /double_press/],
  ];
  for (const [body, reason] of wrong) {
    const { status, body: answer } = await t.api("PUT", "/v1/info-bar", body);
    assert.equal(status, 422);
    assert.match(answer.error, reason);
  }
  assert.deepEqual((await t.api("GET", "/v1/info-bar")).body, INFO_BAR_DEFAULT);
  assert.equal((await t.device("POST", "/v1/device/info-bar", { battery: 101 })).status, 422);
  assert.equal((await t.api("POST", "/v1/device/info-bar", {})).status, 401);
  assert.equal((await t.device("PUT", "/v1/info-bar", INFO_BAR_DEFAULT)).status, 401);
  assert.equal((await t.glance(randomUUID())).kind, "empty");
});

test("knows each time zone's offset, in summer and winter", () => {
  const winter = new Date("2026-01-15T12:00:00Z");
  const summer = new Date("2026-07-15T12:00:00Z");
  for (const [zone, inWinter, inSummer] of [["UTC", 0, 0], ["Europe/London", 0, 60], ["America/St_Johns", -210, -150], ["Asia/Kathmandu", 345, 345]] as const) {
    assert.deepEqual([offsetMinutes(zone, winter), offsetMinutes(zone, summer)], [inWinter, inSummer], zone);
  }
});

test("settings and log lines from when it was called the watch are kept", async () => {
  const t = await setup();
  const old = { ...INFO_BAR_DEFAULT, battery: false };
  await t.db.query("alter table state rename column info_bar to watch");
  await t.db.query("update state set watch = $1", [JSON.stringify(old)]);
  await t.db.query("insert into log (at, what, drill) values (now(), 'watch', false)");
  for (let start = 0; start < 2; start++) {
    await prepare(t.db);
    assert.deepEqual((await t.api("GET", "/v1/info-bar")).body, old);
  }
  assert.equal((await t.api("GET", "/v1/log")).body.entries[0].what, "info-bar");
});

test("a setting that is newer than what was saved has its default", async () => {
  const t = await setup();
  const { chime, ...saved } = { ...INFO_BAR_DEFAULT, hours24: false };
  await t.db.query("update state set info_bar = $1", [JSON.stringify(saved)]);
  assert.deepEqual((await t.api("GET", "/v1/info-bar")).body, { ...saved, chime });
  assert.deepEqual((await t.device("POST", "/v1/device/info-bar", { battery: 64 })).body.show, { ...saved, chime });
});

test("the wearer chooses what each press and tap does, and taps only count while they are on", async () => {
  const t = await setup();
  const controls = { press: "speak", hold: "back", double_press: "next", tap: "next", double_tap: "speak", triple_tap: "none" };
  assert.equal((await t.api("PUT", "/v1/info-bar", { ...INFO_BAR_DEFAULT, controls })).status, 200);
  const now = async () => [(await look(t)).controls, (await t.api("GET", "/v1/status")).body.controls];
  const without = { ...controls, tap: "none", double_tap: "none", triple_tap: "none" };
  assert.deepEqual(await now(), [without, without]);
  assert.deepEqual((await look(t)).show.controls, controls, "the choice is kept");
  await t.api("PUT", "/v1/features", { feature: "taps", on: true });
  assert.deepEqual(await now(), [controls, controls]);
});
