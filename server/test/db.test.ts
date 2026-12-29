import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openDatabase } from "../src/db.ts";

const NOW = "2026-01-15T12:00:00.000Z";

test("times, lists and switches come back as they were", async () => {
  const db = openDatabase(":memory:");
  const { rows } = await db.query(
    `insert into cards (id, module, source, text, options, confirm, context, urgency, status, gate_reason, created_at, lit)
     values ('a', 'agents', 'test', 'Hi', $1, $2, $3, 'normal', 'held', 'held', $4, $5) returning options, confirm, context, created_at, expires_at, lit, repeats`,
    [JSON.stringify(["Yes"]), true, JSON.stringify({ pr: 42 }), NOW, false],
  );
  assert.deepEqual(rows, [{ options: ["Yes"], confirm: true, context: { pr: 42 }, created_at: new Date(NOW), expires_at: null, lit: false, repeats: 0 }]);
  await db.close();
});

test("nothing gets into the middle of a transaction", async () => {
  const db = openDatabase(":memory:");
  const seen: string[] = [];
  await Promise.all([
    db.transaction(async () => {
      seen.push("first in");
      await new Promise((resolve) => setTimeout(resolve, 20));
      seen.push("first out");
    }),
    db.query("select 1").then(() => seen.push("query")),
    db.transaction(async () => void seen.push("second")),
  ]);
  assert.deepEqual(seen, ["first in", "first out", "query", "second"]);
  await db.close();
});

test("what was written is there after opening again, and opening changes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-db-"));
  const path = join(dir, "new", "helm.db");
  const db = openDatabase(path);
  await db.query("update state set battery = 85, features = $1", [JSON.stringify({ todo: true })]);
  await db.close();
  const again = openDatabase(path);
  assert.deepEqual((await again.query("select battery, features from state")).rows, [{ battery: 85, features: { todo: true } }]);
  assert.equal(await again.changes(), 0);
  await again.close();
  rmSync(dir, { recursive: true });
});
