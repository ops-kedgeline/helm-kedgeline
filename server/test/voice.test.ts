// What the words mean that the wearer says on the bar, about a card and in the to-do list.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { LIST_LINES, COLS, type Todo, TODO_LINES, TODO_MAX, WAKE_WORD, command, todoPages, wrap } from "../../shared/contract.ts";
import { setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const HINT = `Say "${WAKE_WORD}" first, or\n"todo"`;
const NOTHING = [{ text: "Nothing to do", ids: [] }];
const heard = async (t: T) => (await t.api("GET", "/v1/messages/next")).body.message;
const told = async (t: T) =>
  (await t.api("GET", "/v1/log")).body.entries.filter((e: any) => ["said", "command", "unheard"].includes(e.what)).map((e: any) => [e.what, e.note]).reverse();

test("command: the wake word, to-dos, and neither", () => {
  for (const text of ["helm call Ann", " Helm, call Ann", "HELM: call Ann", "...helm... call Ann"]) assert.deepEqual(command(text), { to: "agents", text: "call Ann" }, text);
  for (const text of ["todo", "Todo.", "to-do", "To do", "todos", "to-dos", "to dos", "todo list please"]) assert.deepEqual(command(text), { to: "todo" }, text);
  for (const text of ["", "?!", "helm", "Helm.", "helmet on", "call helm", "to", "to dog", "today", "tomato"]) assert.deepEqual(command(text), { to: "nobody" }, text);
  assert.deepEqual(command("Helm, écoute"), { to: "agents", text: "écoute" });
  assert.deepEqual(command("helm $5 for lunch"), { to: "agents", text: "$5 for lunch" });
  assert.deepEqual(command("helm todo"), { to: "agents", text: "todo" });
  assert.deepEqual(command("helm one\ntwo"), { to: "agents", text: "one\ntwo" });
});

test("todoPages: as many whole items on a page as fit", () => {
  const list = (...texts: string[]): Todo[] => texts.map((text, i) => ({ id: `${i}`, text, created_at: "" }));
  assert.deepEqual(todoPages([]), NOTHING);
  assert.deepEqual(todoPages(list("Call the dentist about Tuesday", "Milk")), [{ text: "- Call the dentist\n  about Tuesday   \n- Milk            ", ids: ["0", "1"] }]);
  const full = list(..."abcdefgh");
  assert.deepEqual(todoPages(full).map(({ ids }) => ids.length), [8], "a full page needs no number");
  assert.deepEqual(todoPages([...full, ...list("i")]).map(({ text }) => text.split("\n").at(-1)), ["1/2", "2/2"]);
  const long = "x".repeat(TODO_MAX);
  const pages = todoPages(list("a", "b", "c", "d", long, long, long));
  assert.deepEqual(pages.map(({ ids }) => ids.join("")), ["0123", "4", "5", "6"], "no item is split");
  for (const { text } of pages) assert.ok(text.split("\n").length <= LIST_LINES && text.split("\n").every((line) => line.length <= COLS));
  assert.equal(wrap(long, COLS - 2).length, TODO_LINES);
});

test("on the bar: agents after the wake word, the list after todo, and a note for the rest", async () => {
  const t = await setup();
  await t.flip("todo", true);
  const todos = await t.todos({ add: ["Milk", "Eggs"] });
  assert.deepEqual((await t.say("Helm, what now?")).body, { applied: true });
  assert.deepEqual((await t.say("Todo")).body, { applied: true, todos: [{ text: "- Milk\n- Eggs", ids: todos.map(({ id }) => id) }] });
  assert.deepEqual((await t.say("what now?")).body, { applied: true, show: HINT });
  assert.equal((await heard(t)).text, "what now?");
  assert.equal(await heard(t), null, "only the first was for the agents");
  assert.deepEqual(await told(t), [["said", "what now?"], ["command", "Todo"], ["unheard", "what now?"]]);
  await t.todos({ remove: todos.map(({ id }) => id) });
  assert.deepEqual((await t.say("to do")).body, { applied: true, todos: NOTHING });
});

test("on the bar: says what is switched off, and holding works while one of the two is on", async () => {
  const t = await setup();
  const talk = async () => (await t.device("POST", "/v1/device/info-bar", {})).body.talk;
  assert.deepEqual([await talk(), (await t.say("todo")).body.show], [true, "To-dos are off"]);
  assert.equal((await t.say("hello")).body.show, `Say "${WAKE_WORD}" first`);
  await t.flip("todo", true);
  await t.flip("agents", false);
  assert.deepEqual([await talk(), (await t.say("helm hi")).body.show], [true, "Agents are off"]);
  assert.equal((await t.say("hello")).body.show, 'Say "todo"');
  assert.deepEqual((await t.say("todo")).body.todos, NOTHING);
  assert.deepEqual((await t.say("hello", { todo_ids: [] })).body, { applied: true, show: "Agents are off" });
  await t.flip("todo", false);
  assert.deepEqual([await talk(), (await t.say("todo")).status], [false, 403]);
  await t.flip("agents", true);
  assert.equal(await heard(t), null, "nothing was kept for later");
  assert.deepEqual(await told(t), [["unheard", "todo"], ["unheard", "hello"], ["unheard", "helm hi"], ["unheard", "hello"], ["command", "todo"], ["unheard", "hello"]]);
});

test("about a card or in the list, everything goes to the agents, with that context", async () => {
  const t = await setup();
  await t.flip("todo", true);
  const card = await t.card();
  const [milk, eggs] = await t.todos({ add: ["Milk", "Eggs"] });
  assert.deepEqual((await t.say("todo", { card_id: card.id })).body, { applied: true });
  assert.deepEqual((await t.say("Helm, buy two", { todo_ids: [eggs.id] })).body, { applied: true });
  await t.say("add tea", { todo_ids: [] });
  await t.say("this is done", { todo_ids: [eggs.id, milk.id] });
  await t.say("and now?", { todo_ids: [eggs.id] });

  const first = await heard(t);
  assert.deepEqual([first.text, first.reply_to.id, first.todo], ["todo", card.id, null]);
  const second = await heard(t);
  assert.deepEqual([second.text, second.reply_to, second.todo], ["buy two", null, { list: [milk, eggs], on: [eggs.id] }]);
  assert.deepEqual((await heard(t)).todo.on, []);
  await t.todos({ remove: [milk.id] });
  assert.deepEqual((await heard(t)).todo, { list: [eggs], on: [eggs.id] }, "the list as it is now, and that item is gone");
  await t.flip("todo", false);
  assert.equal((await heard(t)).todo, null, "a list that is switched off goes nowhere");
  assert.equal((await t.say("hi", { todo_ids: 5 })).status, 422);
});

test("a repeated event changes nothing and gets the same note, or the list as it is now", async () => {
  const t = await setup();
  const send = async (event_id: string, text: string, fields = {}) => (await t.say(text, { event_id, ...fields })).body;
  assert.deepEqual(await send("off", "todo"), { applied: true, show: "To-dos are off" });
  await t.flip("todo", true);
  assert.deepEqual(await send("off", "todo"), { applied: false, show: "To-dos are off" });
  assert.deepEqual(await send("list", "todo"), { applied: true, todos: NOTHING });
  const todos = await t.todos({ add: ["Milk"] });
  assert.deepEqual(await send("list", "todo"), { applied: false, todos: todoPages(todos) });
  assert.deepEqual(await send("said", "helm hi"), { applied: true });
  assert.deepEqual(await send("said", "helm hi"), { applied: false });
  assert.equal((await heard(t)).text, "hi");
  assert.equal(await heard(t), null);
  assert.equal((await told(t)).length, 3);

  const card_id = randomUUID();
  for (let i = 0; i < 2; i++) assert.equal((await t.say("hi", { event_id: "lost", card_id })).status, 404, "a refused event is not remembered");
});

test("the simulator gets the same replies, and the log marks them", async () => {
  const t = await setup();
  await t.flip("todo", true);
  const { body } = await t.api("POST", "/v1/drill/events", { event_id: "d", type: "message", text: "hello" });
  assert.deepEqual(body, { applied: true, show: HINT });
  const [entry] = (await t.api("GET", "/v1/log")).body.entries;
  assert.deepEqual([entry.what, entry.drill], ["unheard", true]);
});
