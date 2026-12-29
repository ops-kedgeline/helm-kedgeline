import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";
import { Backup, EVERY_MS, type OpenVault, postgres, restore } from "../src/backup.ts";
import { openDatabase } from "../src/db.ts";

const dir = mkdtempSync(join(tmpdir(), "helm-backup-"));
after(() => rmSync(dir, { recursive: true }));

/** Postgres to copy to: a throwaway schema on TEST_DATABASE_URL, as in production, or else one in memory. */
async function vault(t: { after(work: () => Promise<unknown>): void }) {
  const url = process.env.TEST_DATABASE_URL;
  let opened = 0;
  let open: OpenVault;
  if (url) {
    const schema = `helm_test_${randomUUID().replaceAll("-", "")}`;
    const admin = async (statement: string) => {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      await client.query(statement).finally(() => client.end());
    };
    await admin(`create schema ${schema}`);
    t.after(() => admin(`drop schema ${schema} cascade`));
    const scoped = new URL(url);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    open = postgres(scoped.href);
  } else {
    const lite = await PGlite.create("memory://");
    t.after(() => lite.close());
    open = async () => ({ query: (text, params) => lite.query(text, params), end: async () => {} });
  }
  const counted: OpenVault = () => (opened++, open());
  const sizes = async (): Promise<number[]> => {
    const client = await open();
    return (await client.query("select octet_length(data) as n from backups order by at").finally(() => client.end())).rows.map(({ n }) => n);
  };
  return { open: counted, opened: () => opened, sizes };
}
const down: OpenVault = async () => {
  throw new Error("no connection");
};
const file = () => join(dir, randomUUID(), "helm.db");
const add = (db: ReturnType<typeof openDatabase>, text: string) =>
  db.query("insert into todos (id, text, created_at) values ($1, $1, '2026-01-15T12:00:00.000Z')", [text]);
const texts = async (db: ReturnType<typeof openDatabase>) => (await db.query<{ text: string }>("select text from todos order by seq")).rows.map(({ text }) => text);

test("a lost disk gets the newest copy back, with everything but the photos", async (t) => {
  const { open } = await vault(t);
  const db = openDatabase(file());
  const backup = new Backup(db, open);
  await add(db, "Milk");
  await backup.copy();
  await add(db, "Eggs");
  const image = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), randomBytes(50_000)]);
  await db.query("insert into photos (id, image, created_at) values ('p', $1, '2026-01-15T12:00:00.000Z')", [image]);
  const bytes = await db.snapshot();
  assert.ok(!bytes.includes(image.subarray(0, 100)) && !bytes.includes(image.subarray(-100)), "not even as leftovers in the file");
  await backup.copy();
  assert.equal((await db.query("select 1 from photos")).rows.length, 1, "they stay on the server");
  await db.close();

  const fresh = file();
  assert.equal(await restore(open, fresh), true);
  const back = openDatabase(fresh);
  assert.deepEqual(await texts(back), ["Milk", "Eggs"]);
  assert.deepEqual((await back.query("select 1 from photos")).rows, []);
  await add(back, "Bread");
  await back.close();
  assert.equal(await restore(open, fresh), false, "a database that is there stays");
  const again = openDatabase(fresh);
  assert.deepEqual(await texts(again), ["Milk", "Eggs", "Bread"]);
  await again.close();
});

test("connects only when something changed, and looking changes nothing", async (t) => {
  const { open, opened } = await vault(t);
  const db = openDatabase(file());
  const backup = new Backup(db, open);
  await add(db, "Milk");
  assert.deepEqual([await backup.copy(), await backup.copy()], [true, false]);
  await texts(db);
  assert.equal(await backup.copy(), false);
  assert.equal(opened(), 1);
  await add(db, "Eggs");
  assert.deepEqual(await Promise.all([backup.copy(), backup.copy()]), [true, false]);
  await db.close();
});

test("keeps as many copies as there is room for, and always the newest", async (t) => {
  const { open, sizes } = await vault(t);
  const db = openDatabase(file());
  await add(db, randomBytes(50_000).toString("hex")); // so that all are about as big
  await new Backup(db, open).copy();
  const roomy = new Backup(db, open, Math.round(3.5 * (await sizes())[0]));
  for (let i = 0; i < 6; i++) {
    await add(db, `To-do ${i}`);
    await roomy.copy();
  }
  assert.equal((await sizes()).length, 3);
  await add(db, "Last");
  await new Backup(db, open, 1).copy();
  assert.equal((await sizes()).length, 1);
  await db.close();
  const fresh = file();
  await restore(open, fresh);
  const back = openDatabase(fresh);
  assert.equal((await texts(back)).at(-1), "Last");
  await back.close();
});

test("starts empty when there is no copy, but not when the copies can't be reached", async (t) => {
  const { open } = await vault(t);
  const path = file();
  assert.equal(await restore(open, path), false);
  await assert.rejects(restore(down, path), /no connection/);
  assert.equal(existsSync(path), false);
});

test("a copy that fails is tried again, and told about once", async (t) => {
  const { open } = await vault(t);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const db = openDatabase(":memory:");
  let up = false;
  const backup = new Backup(db, () => (up ? open() : down()));
  const failures: unknown[] = [];
  backup.repeat((error) => failures.push(error));
  const round = async () => {
    t.mock.timers.tick(EVERY_MS);
    await new Promise((resolve) => setTimeout(resolve, 300));
  };
  await round();
  await round();
  assert.equal(failures.length, 1);
  up = true;
  await round();
  assert.equal(await backup.copy(), false, "the third try made it");
  up = false;
  await add(db, "Milk");
  await round();
  assert.equal(failures.length, 2);
  await db.close();
});

test("a copy leaves no files behind", async (t) => {
  const before = process.env.TMPDIR;
  const own = (process.env.TMPDIR = mkdtempSync(join(dir, "tmp-"))); // the computer's own holds files of others
  t.after(() => (before === undefined ? delete process.env.TMPDIR : (process.env.TMPDIR = before)));
  const db = openDatabase(":memory:");
  assert.equal((await db.snapshot()).subarray(0, 15).toString(), "SQLite format 3");
  assert.equal(tmpdir(), own);
  assert.deepEqual(readdirSync(own), []);
  await db.close();
});

test("a day full of changes wakes Neon 24 times, and a day without any not at all", async (t) => {
  const { open, opened } = await vault(t);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const db = openDatabase(":memory:");
  const backup = new Backup(db, open);
  backup.repeat((error) => assert.fail(String(error)));
  const day = async (busy: boolean) => {
    const before = opened();
    for (let hour = 0; hour < 24; hour++) {
      if (busy) await add(db, `To-do ${hour}`);
      t.mock.timers.tick(60 * 60_000);
      if (busy) await until(() => opened() > before + hour);
    }
    return opened() - before;
  };
  assert.deepEqual([await day(true), await day(false)], [24, 0]);
  await backup.copy(); // waits for those that are still looking
  await db.close();
});

/** Waits for the copy that a timer began, for up to 2 seconds. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  await new Promise((resolve) => setTimeout(resolve, 20));
}
