import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { LogEntry } from "../../shared/contract.ts";
import { openDatabase } from "../src/db.ts";
import { readLog } from "../src/log.ts";
import { Turns } from "../src/turns.ts";
import { HOUR, MINUTE, SECOND, setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const read = async (t: T, query = ""): Promise<LogEntry[]> => (await t.api("GET", `/v1/log${query}`)).body.entries;
/** Oldest first, without what differs per run. */
const told = async (t: T) => (await read(t)).reverse().map(({ what, note, card }) => [what, card?.text ?? null, note]);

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
  assert.deepEqual(await told(t), [
    ["arrived", "Build done", "held: not urgent"],
    ["repeated", "Build done", null],
    ["arrived", "Ship it?", "now: a question"],
    ["shown", "Ship it?", null],
    ["timeout", "Ship it?", null],
    ["later", "Ship it?", null],
    ["looked", "Ship it?", null],
    ["answered", "Ship it?", "No"],
    ["looked", "Build done", null],
    ["looked", null, null],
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

test("the server notes when it comes on and goes off", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-log-"));
  const child = spawn(process.execPath, ["src/index.ts"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, HELM_DEV: "1", PORT: String(20_000 + Math.floor(Math.random() * 20_000)), HELM_DATA_DIR: join(dir, "db"), BACKUP_URL: "" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = once(child, "exit");
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  while (!out.includes("Helm server on port")) await once(child.stdout, "data");
  setTimeout(() => child.kill("SIGTERM"), 300);
  assert.deepEqual(await ended, [0, null]);
  const db = openDatabase(join(dir, "db", "helm.db"));
  const entries = await readLog(new Turns(db, () => new Date()), { limit: 10 });
  assert.deepEqual(entries.map(({ what, note }) => [what, note]), [["off", null], ["on", null]]);
  await db.close();
  rmSync(dir, { recursive: true });
});
