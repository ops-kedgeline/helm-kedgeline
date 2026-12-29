import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type LogEntry, PHOTO_MAX_BYTES, PHOTOS_KEPT } from "../../shared/contract.ts";
import { openDatabase } from "../src/db.ts";
import { readLog } from "../src/log.ts";
import { Turns } from "../src/turns.ts";
import { HOUR, MINUTE, SECOND, setup } from "./helper.ts";

const jpeg = (size = 10) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(size - 3, 7)]).toString("base64");
type T = Awaited<ReturnType<typeof setup>>;
const read = async (t: T, query = ""): Promise<LogEntry[]> => (await t.api("GET", `/v1/log${query}`)).body.entries;
/** Oldest first, without what differs per run. */
const told = async (t: T) => (await read(t)).reverse().map(({ what, note, drill, card }) => [what, card?.text ?? null, note, drill]);

test("writes down the life of a card and a question", async () => {
  const t = await setup();
  await t.card({ text: "Build done", body: "All 318 checks", dedupe_key: "b" });
  t.pass(SECOND);
  await t.card({ text: "Build done", dedupe_key: "b" });
  t.pass(SECOND);
  const ask = await t.ask();
  t.pass(SECOND);
  for (const event of [{ type: "delivered" }, { type: "timeout" }, { type: "later" }]) {
    await t.event({ ...event, card_id: ask.id });
    t.pass(SECOND);
  }
  assert.ok(await t.glance());
  t.pass(SECOND);
  await t.event({ type: "answer", card_id: ask.id, option: 1 });
  t.pass(SECOND);
  await t.glance();
  t.pass(SECOND);
  await t.glance();
  t.pass(SECOND);
  await t.gate({ max_now_per_hour: 3 });
  assert.deepEqual(await told(t), [
    ["arrived", "Build done", "held: not urgent", false],
    ["repeated", "Build done", null, false],
    ["arrived", "Ship it?", "now: a question", false],
    ["shown", "Ship it?", null, false],
    ["timeout", "Ship it?", null, false],
    ["later", "Ship it?", null, false],
    ["looked", "Ship it?", null, false],
    ["answered", "Ship it?", "No", false],
    ["looked", "Build done", null, false],
    ["looked", null, null, false],
    ["gate", null, null, false],
  ]);
});

test("a retry or a refused change adds nothing", async () => {
  const t = await setup();
  const ask = await t.ask({ idempotency_key: "k" });
  await t.ask({ idempotency_key: "k" });
  const event_id = randomUUID();
  for (let i = 0; i < 2; i++) await t.event({ type: "delivered", card_id: ask.id, event_id });
  const look = randomUUID();
  await t.glance(look);
  await t.glance(look);
  await t.api("POST", `/v1/cards/${ask.id}/dismiss`);
  await t.api("POST", `/v1/cards/${ask.id}/dismiss`);
  assert.equal((await t.api("POST", `/v1/cards/${ask.id}/answer`, { option: 0 })).status, 409);
  await t.event({ type: "status", battery: 50 });
  assert.deepEqual((await told(t)).map(([what]) => what), ["arrived", "shown", "looked", "dismissed"]);
});

test("an expiry is written at the time it happened, not when it was noticed", async () => {
  const t = await setup();
  await t.ask({ ttl_s: 60 });
  t.pass(HOUR);
  await t.card({ text: "Later" });
  const entries = await read(t);
  assert.deepEqual(entries.map((entry) => [entry.what, entry.at]), [
    ["arrived", "2026-01-15T13:00:00.000Z"],
    ["expired", "2026-01-15T12:01:00.000Z"],
    ["arrived", "2026-01-15T12:00:00.000Z"],
  ]);
});

test("pages through the log, also where lines share a moment", async () => {
  const t = await setup();
  for (let i = 0; i < 7; i++) {
    await t.card({ text: `card ${i}`, body: "Details" });
    if (i % 3 === 0) t.pass(MINUTE);
  }
  const all = await read(t);
  assert.deepEqual(all.map((entry) => entry.card!.text), [6, 5, 4, 3, 2, 1, 0].map((i) => `card ${i}`));
  assert.equal(all[0].card!.body, "Details");
  const pages = [];
  for (let page = await read(t, "?limit=2"); page.length; page = await read(t, `?limit=2&before=${page.at(-1)!.id}`)) pages.push(...page);
  assert.deepEqual(pages, all);
  assert.equal((await t.api("GET", "/v1/log?before=x")).status, 400);
  assert.equal((await t.device("GET", "/v1/log")).status, 401);
});

test("a drill does what the glasses do, and is marked as one", async () => {
  const t = await setup();
  assert.equal((await t.api("GET", "/v1/drill/next")).status, 204);
  const ask = await t.ask();
  assert.equal((await t.api("GET", "/v1/drill/next")).body.card.id, ask.id);
  const event = (fields: object) => t.api("POST", "/v1/drill/events", { event_id: randomUUID(), ...fields });
  assert.deepEqual((await event({ type: "delivered", card_id: ask.id, battery: 15 })).body, { applied: true });
  assert.equal((await t.api("GET", "/v1/status")).body.device.battery, 15);
  assert.equal((await t.api("POST", "/v1/drill/glance", { event_id: randomUUID() })).body.card.id, ask.id);
  await event({ type: "answer", card_id: ask.id, option: 0 });
  assert.deepEqual([(await t.read(ask.id)).status, (await t.read(ask.id)).answered_via], ["answered", "glasses"]);
  assert.deepEqual((await told(t)).map(([what, , , drill]) => [what, drill]), [
    ["arrived", false], ["shown", true], ["looked", true], ["answered", true],
  ]);
  for (const path of ["next", "events", "glance"]) assert.equal((await t.device(path === "next" ? "GET" : "POST", `/v1/drill/${path}`, path === "next" ? undefined : {})).status, 401);
});

test("a drill can set off a webhook without its secret, only with the API token", async () => {
  const t = await setup();
  const hook = (await t.api("POST", "/v1/hooks", { name: "github", template: "{{repo}} merged" })).body;
  const { status, body } = await t.api("POST", `/v1/drill/hooks/${hook.id}`, { repo: "helm" });
  assert.deepEqual([status, body.text, body.source], [202, "helm merged", "github"]);
  assert.deepEqual(await told(t), [["arrived", "helm merged", "held: not urgent", true]]);
  assert.equal((await t.api("POST", `/v1/drill/hooks/${randomUUID()}`, {})).status, 404);
  assert.equal((await t.device("POST", `/v1/drill/hooks/${hook.id}`, {})).status, 401);
  assert.equal((await t.app.request(`/hooks/${hook.id}/null`, { method: "POST", body: "{}" })).status, 404);
});

test("keeps photos for the agents, the newest few, and deletes them on request", async () => {
  const t = await setup();
  assert.deepEqual((await t.api("GET", "/v1/photos/latest")).body, { error: "There are no photos." });
  const first = (await t.api("POST", "/v1/photos", { image: jpeg(), note: " What is this? " })).body;
  assert.deepEqual(Object.keys(first), ["id", "note", "created_at"]);
  const { body } = await t.api("GET", "/v1/photos/latest");
  assert.deepEqual(body, { ...first, note: "What is this?", image: jpeg() });
  assert.deepEqual((await t.api("GET", `/v1/photos/${first.id}`)).body, body);

  let newest = first;
  for (let i = 0; i < PHOTOS_KEPT; i++) newest = (await t.api("POST", "/v1/photos", { image: jpeg(20) })).body;
  assert.equal((await t.api("GET", `/v1/photos/${first.id}`)).status, 404);
  assert.equal((await t.api("DELETE", `/v1/photos/${newest.id}`)).status, 204);
  assert.equal((await t.api("DELETE", `/v1/photos/${newest.id}`)).status, 404);
  assert.notEqual((await t.api("GET", "/v1/photos/latest")).body.id, newest.id);
  const entries = await read(t);
  assert.equal(entries.length, PHOTOS_KEPT + 1);
  assert.deepEqual([entries[0].photo_id, entries.at(-1)!.photo_id, entries.at(-1)!.note], [null, null, "What is this?"]);
  assert.ok(entries[1].photo_id);
});

test("refuses what is not a small JPEG", async () => {
  const t = await setup();
  const send = async (image: unknown) => (await t.api("POST", "/v1/photos", { image })).status;
  assert.equal(await send(jpeg(PHOTO_MAX_BYTES)), 201);
  assert.equal(await send(jpeg(PHOTO_MAX_BYTES + 1)), 422);
  assert.equal(await send(Buffer.from("<svg onload=alert(1)>").toString("base64")), 422);
  assert.equal(await send("not base64!"), 422);
  assert.equal(await send(""), 422);
  assert.equal((await t.device("GET", "/v1/photos/latest")).status, 401);
});

test("the server notes when it comes on and goes off, and why", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-log-"));
  const run = async (idle: string, signal?: "SIGTERM") => {
    const child = spawn(process.execPath, ["src/index.ts"], {
      cwd: new URL("..", import.meta.url),
      env: { ...process.env, HELM_DEV: "1", PORT: String(20_000 + Math.floor(Math.random() * 20_000)), HELM_DATA_DIR: join(dir, "db"), HELM_IDLE_OFF_MIN: idle, DATABASE_URL: "" },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const ended = once(child, "exit");
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    while (!out.includes("Helm server on port")) await once(child.stdout, "data");
    if (signal) setTimeout(() => child.kill(signal), 300);
    assert.deepEqual(await ended, [0, null]);
  };
  await run("0.02");
  await run("", "SIGTERM");
  const db = await openDatabase({ dir: join(dir, "db") });
  assert.deepEqual((await readLog(new Turns(db, () => new Date()), { limit: 10 })).reverse().map((entry) => [entry.what, entry.note]), [
    ["on", null], ["off", "not used for 0.02 minutes"], ["on", null], ["off", null],
  ]);
  await db.close();
  rmSync(dir, { recursive: true });
});
