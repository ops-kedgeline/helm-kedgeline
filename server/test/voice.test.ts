// What the words mean that the wearer says on the bar, about a card and in the to-do list.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { END_COLS, PAGE_LINES, TODO_COLS, type EventReply, type Todo, TODO_LINES, TODO_MAX, WAKE_WORD, afterWakeWord, todoPages, wrap } from "../../shared/contract.ts";
import { setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const HINT = `Say "${WAKE_WORD}" first, or\n"todo"`;
const NOTHING = [{ text: "Nothing to do", ids: [] }];
/** What the glasses show after these words, or null. */
const shown = async (t: T, text: string, fields = {}) => ((await t.say(text, fields)).body as EventReply).card?.pages ?? null;
const told = async (t: T) =>
  (await t.api("GET", "/v1/log")).body.entries.filter((e: any) => ["said", "command", "unheard"].includes(e.what)).map((e: any) => [e.what, e.note]).reverse();

test("the wake word", () => {
  for (const text of ["helm call Ann", " Helm, call Ann", "HELM: call Ann", "...helm... call Ann"]) assert.equal(afterWakeWord(text), "call Ann", text);
  for (const text of ["", "?!", "helm", "Helm.", "helmet on", "call helm", "todo"]) assert.equal(afterWakeWord(text), null, text);
  assert.equal(afterWakeWord("Helm, écoute"), "écoute");
  assert.equal(afterWakeWord("helm $5 for lunch"), "$5 for lunch");
  assert.equal(afterWakeWord("helm one\ntwo"), "one\ntwo");
});

test("the word that opens the to-do list", async () => {
  const t = await setup();
  await t.flip("todo", true);
  for (const text of ["todo", "Todo.", "to-do", "To do", "todos", "to-dos", "to dos", "todo list please"]) assert.deepEqual(await shown(t, text), ["Nothing to do"], text);
  for (const text of ["to", "to dog", "today", "tomato", "helm", "?!"]) assert.deepEqual(await shown(t, text), [HINT], text);
  assert.equal(await shown(t, "helm todo"), null, "that is for the agents");
});

test("todoPages: as many whole items on a page as fit", () => {
  const list = (...texts: string[]): Todo[] => texts.map((text, i) => ({ id: `${i}`, text, created_at: "" }));
  assert.deepEqual(todoPages([]), NOTHING);
  assert.deepEqual(todoPages(list("Call the dentist about Tuesday", "Milk")), [{ text: "- Call the dentist\n  about Tuesday   \n- Milk            ", ids: ["0", "1"] }]);
  const full = list(..."abcdefghij");
  assert.deepEqual(todoPages(full).map(({ ids }) => ids.length), [10], "a full page needs no number");
  assert.deepEqual(todoPages([...full, ...list("k")]).map(({ text }) => text.split("\n").at(-1)), ["1/2", "2/2"]);
  const long = "x".repeat(TODO_MAX);
  const pages = todoPages(list("a", "b", "c", "d", long, long, long));
  assert.deepEqual(pages.map(({ ids }) => ids.join("")), ["01234", "56"], "no item is split");
  for (const { text } of pages) assert.ok(text.split("\n").length <= PAGE_LINES && text.split("\n").every((line) => line.length <= END_COLS));
  assert.equal(wrap(long, TODO_COLS).length, TODO_LINES);
});

test("on the bar: agents after the wake word, the list after todo, and a note for the rest", async () => {
  const t = await setup();
  await t.flip("todo", true);
  const todos = await t.todos({ add: ["Milk", "Eggs"] });
  assert.deepEqual((await t.say("Helm, what now?")).body, { applied: true });
  const { card } = (await t.say("Todo")).body;
  assert.deepEqual(card, { id: card.id, pages: ["- Milk\n- Eggs"], options: [], rows: [], confirm: false, loops: true });
  assert.deepEqual((await t.say("what now?")).body, { applied: true, card: { id: null, pages: [HINT], options: [], rows: [], confirm: false, loops: false } });
  assert.equal((await t.heard())!.text, "what now?");
  assert.equal(await t.heard(), null, "only the first was for the agents");
  assert.deepEqual(await told(t), [["said", "what now?"], ["command", "Todo"], ["unheard", "what now?"]]);
  await t.todos({ remove: todos.map(({ id }) => id) });
  assert.deepEqual(await shown(t, "to do"), ["Nothing to do"]);
});

test("on the bar: says what is switched off, and holding works while one of the two is on", async () => {
  const t = await setup();
  const talk = async () => (await t.device("POST", "/v1/device/info-bar", {})).body.talk;
  assert.deepEqual([await talk(), await shown(t, "todo")], [true, ["To-dos are off"]]);
  assert.deepEqual(await shown(t, "hello"), [`Say "${WAKE_WORD}" first`]);
  await t.flip("todo", true);
  await t.flip("agents", false);
  assert.deepEqual([await talk(), await shown(t, "helm hi")], [true, ["Agents are off"]]);
  assert.deepEqual(await shown(t, "hello"), ['Say "todo"']);
  const { card } = (await t.say("todo")).body;
  assert.deepEqual(await shown(t, "hello", { card_id: card.id }), ["Agents are off"]);
  await t.flip("todo", false);
  assert.deepEqual([await talk(), (await t.say("todo")).status], [false, 403]);
  await t.flip("agents", true);
  assert.equal(await t.heard(), null, "nothing was kept for later");
  assert.deepEqual(await told(t), [["unheard", "todo"], ["unheard", "hello"], ["unheard", "helm hi"], ["unheard", "hello"], ["command", "todo"], ["unheard", "hello"]]);
});

test("in the list everything goes to an agent, with the list and the items on that page", async () => {
  const t = await setup();
  await t.flip("todo", true);
  const card = await t.card();
  assert.deepEqual((await t.say("todo", { card_id: card.id })).body, { applied: true }, "about a card, no word is a command");
  assert.deepEqual([(await t.heard("test"))!.text, await t.heard("test")], ["todo", null]);

  const todos = await t.todos({ add: Array.from({ length: 12 }, (_, i) => `Item ${i}`) });
  const list = todos.map(({ id, text }) => ({ id, text }));
  const { id, pages } = (await t.say("todo")).body.card;
  assert.equal(pages.length, 2);
  assert.deepEqual((await t.say("Helm, this is done", { card_id: id, page: 1 })).body, { applied: true });
  const second = await t.heard();
  assert.deepEqual([second!.text, second!.card!.module, second!.context], ["this is done", "todo", { todos: list, on: list.slice(9).map(({ id }) => id) }]);

  await t.todos({ remove: [list[0].id] });
  await t.say("and now?", { card_id: id });
  assert.deepEqual((await t.heard())!.context, { todos: list.slice(1), on: list.slice(1, 9).map(({ id }) => id) }, "an item that is gone is on no page");
  await t.say("nowhere", { card_id: id, page: 9 });
  assert.deepEqual(((await t.heard())!.context as any).on, []);
  await t.flip("todo", false);
  await t.say("hi", { card_id: id });
  assert.deepEqual((await t.heard())!.context, { todos: [], on: [] }, "a list that is switched off goes nowhere");
});

test("a repeated event changes nothing and gets the same reply", async () => {
  const t = await setup();
  const send = async (event_id: string, text: string, fields = {}) => (await t.say(text, { event_id, ...fields })).body;
  const off = await send("off", "todo");
  assert.deepEqual(off.card.pages, ["To-dos are off"]);
  await t.flip("todo", true);
  assert.deepEqual(await send("off", "todo"), { ...off, applied: false });
  const list = await send("list", "todo");
  await t.todos({ add: ["Milk"] });
  assert.deepEqual(await send("list", "todo"), { ...list, applied: false });
  assert.deepEqual(await send("said", "helm hi"), { applied: true });
  assert.deepEqual(await send("said", "helm hi"), { applied: false });
  assert.equal((await t.heard())!.text, "hi");
  assert.equal(await t.heard(), null);
  assert.equal((await told(t)).length, 3);

  const card_id = randomUUID();
  for (let i = 0; i < 2; i++) assert.equal((await t.say("hi", { event_id: "lost", card_id })).status, 404, "a refused event is not remembered");
});

test("the simulator gets the same replies, and the log marks them", async () => {
  const t = await setup();
  await t.flip("todo", true);
  const { body } = await t.api("POST", "/v1/drill/events", { event_id: "d", type: "said", text: "hello" });
  assert.deepEqual(body.card.pages, [HINT]);
  const [entry] = (await t.api("GET", "/v1/log")).body.entries;
  assert.deepEqual([entry.what, entry.drill], ["unheard", true]);
});
