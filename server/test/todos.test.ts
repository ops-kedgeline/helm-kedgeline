import assert from "node:assert/strict";
import { test } from "node:test";
import { TODOS_MAX } from "../../shared/contract.ts";
import { prepare } from "../src/db.ts";
import { setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const texts = async (t: T, change?: object) => (await t.todos(change)).map(({ text }) => text);
const told = async (t: T) => (await t.api("GET", "/v1/log")).body.entries.filter((e: any) => e.what === "todo").map((e: any) => e.note).reverse();
async function withTodos() {
  const t = await setup();
  await t.flip("todo", true);
  return t;
}

test("adds and removes, oldest first, and a retry changes nothing", async () => {
  const t = await withTodos();
  assert.deepEqual(await t.todos(), []);
  const [milk, ann] = await t.todos({ add: ["Milk", " Call\nAnn “today” "] });
  assert.deepEqual([milk.text, ann.text, milk.created_at], ["Milk", 'Call Ann "today"', "2026-01-15T12:00:00.000Z"]);
  const change = { add: ["Eggs", "eggs", 'CALL ANN "today"'], remove: [milk.id, "unknown"] };
  const after = await t.todos(change);
  assert.deepEqual(after.map(({ text }) => text), ['Call Ann "today"', "Eggs"]);
  assert.deepEqual(await t.todos(change), after);
  assert.deepEqual(await t.todos(), after);
  assert.deepEqual(await told(t), ['added: Milk, Call Ann "today"', "done: Milk", "added: Eggs"]);
});

test("refuses texts that do not fit, and then changes nothing", async () => {
  const t = await withTodos();
  const [milk] = await t.todos({ add: ["Milk"] });
  const wrong: [object, RegExp][] = [
    [{ add: ["Eggs", " \n "] }, /add\.1: must not be empty/],
    [{ add: ["a".repeat(61)] }, /at most 60 characters/],
    [{ add: ["lighthouse ".repeat(5)] }, /more than 4 lines/],
    [{ add: "Eggs" }, /add/],
    [{ remove: [1] }, /remove/],
  ];
  for (const [body, reason] of wrong) {
    const { status, body: answer } = await t.api("POST", "/v1/todos", { remove: [milk.id], ...body });
    assert.equal(status, 422, JSON.stringify(body));
    assert.match(answer.error, reason);
  }
  assert.deepEqual(await texts(t), ["Milk"]);
  assert.equal((await texts(t, { add: ["a".repeat(60)] })).length, 2, "60 letters are four lines");
});

test("holds 30, and removing makes room in the same change", async () => {
  const t = await withTodos();
  const full = await t.todos({ add: Array.from({ length: TODOS_MAX }, (_, i) => `Item ${i}`) });
  assert.equal(full.length, TODOS_MAX);
  const { status, body } = await t.api("POST", "/v1/todos", { add: ["One more", "And one"], remove: [full[0].id] });
  assert.deepEqual([status, body.error], [422, "The list would have more than 30 to-dos."]);
  assert.deepEqual(await t.todos(), full, "all or nothing");
  assert.equal((await t.todos({ add: ["item 3"] })).length, TODOS_MAX, "already there");
  assert.equal((await texts(t, { add: ["One more"], remove: [full[0].id] })).at(-1), "One more");
});

test("answers 403 while switched off, keeps the items, and is not for the bridge", async () => {
  const t = await withTodos();
  await t.todos({ add: ["Milk"] });
  await t.flip("todo", false);
  for (const [method, change] of [["GET"], ["POST", { add: ["Eggs"] }]] as const) {
    const { status, body } = await t.api(method, "/v1/todos", change);
    assert.deepEqual([status, body.error], [403, "To-dos are switched off in Helm."]);
  }
  await t.flip("todo", true);
  assert.deepEqual(await texts(t), ["Milk"]);
  assert.equal((await t.device("GET", "/v1/todos")).status, 401);
});

test("a database from before gets the new tables, and its messages are still heard", async () => {
  const t = await setup();
  await t.say("helm hello");
  await t.db.query("alter table messages drop column todo_ids");
  await t.db.query("drop table todos");
  await t.db.query("drop table usage");
  for (let i = 0; i < 2; i++) await prepare(t.db);
  const { message } = (await t.api("GET", "/v1/messages/next")).body;
  assert.deepEqual([message.text, message.todo], ["hello", null]);
  await t.flip("todo", true);
  assert.deepEqual(await texts(t, { add: ["Milk"] }), ["Milk"]);
  assert.equal((await t.api("GET", "/v1/helper")).body.today.calls, 0);
});
