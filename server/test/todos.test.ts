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

test("a database from before December 2026 is brought up to date, and its messages are still heard", async () => {
  const t = await setup();
  const [ask, card] = [await t.ask(), await t.card()];
  await t.say("helm hello");
  await t.event({ type: "said", text: "Why?", card_id: card.id });
  for (const statement of [
    "alter table responses drop column option, drop column context, drop column source, add column todo_ids jsonb",
    "alter table responses rename to messages",
    "drop index cards_open",
    "alter table cards drop column module, drop column pages, drop column context, add column kind text",
    "update cards set kind = case when options = '[]' then 'info' else 'ask' end",
    "alter table cards alter column kind set not null",
    "drop table todos",
    "drop table usage",
  ]) await t.db.query(statement);
  for (let i = 0; i < 2; i++) await prepare(t.db);
  assert.deepEqual([await t.heard(), await t.heard()].map((r) => [r!.text, r!.option, r!.card?.id ?? null]), [["hello", null, null], ["Why?", null, card.id]]);
  assert.equal((await t.read(ask.id)).module, "agents");
  assert.deepEqual((await t.event({ type: "answer", card_id: ask.id, option: 0 })).body, { applied: true });
  await t.flip("todo", true);
  assert.deepEqual(await texts(t, { add: ["Milk"] }), ["Milk"]);
  assert.equal((await t.api("GET", "/v1/helper")).body.today.calls, 0);
});
