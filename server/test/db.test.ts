import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

test("a database from before 2027 opens: its cards and log stay, and what Helm no longer has is gone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "helm-db-"));
  const path = join(dir, "helm.db");
  await openDatabase(path).close();
  const old = new DatabaseSync(path);
  old.exec(`
    alter table log add column drill integer not null default 0;
    alter table log add column photo_id text;
    alter table state add column gate text not null default '{}';
    create table photos (id text primary key);
    create table hooks (id text primary key);
    insert into log (at, what, note, drill) values ('${NOW}', 'gate', 'rules', 1);
    insert into cards (id, module, source, text, options, confirm, lit, urgency, status, gate_reason, created_at)
      select value, value, 's', 'Hi', '[]', 0, 0, 'normal', 'held', 'held', '${NOW}' from json_each('["agents", "webhooks", "helper", "todo"]');
  `);
  old.close();
  const db = openDatabase(path);
  assert.deepEqual((await db.query("select id, module from cards order by id")).rows, [
    { id: "agents", module: "agents" }, { id: "helper", module: "agents" }, { id: "todo", module: "todo" }, { id: "webhooks", module: "agents" },
  ]);
  assert.deepEqual((await db.query("select what, note from log")).rows, [{ what: "gate", note: "rules" }]);
  assert.deepEqual((await db.query("select name from sqlite_master where name in ('photos', 'hooks')")).rows, []);
  const columns = (await db.query<{ name: string }>("select name from pragma_table_info('log') union all select name from pragma_table_info('state')")).rows.map(({ name }) => name);
  for (const gone of ["drill", "photo_id", "gate"]) assert.ok(!columns.includes(gone), gone);
  await db.close();
  rmSync(dir, { recursive: true });
});
