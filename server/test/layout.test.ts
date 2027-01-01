// What fits on the glasses: lines, pages and the two sides of the screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import {
  type Card, OPTION_MAX, PAGE_LINES, SCREEN_W, SIDE_W, TIME_STYLE, type Todo, TODO_MAX, clip, fit, listItem, listPages, pagesOf, sideWidth, textWidth, toAscii, toScreen, todoPages, widthOf, wrap,
} from "../../shared/contract.ts";

const FULL = textWidth([]);
const ascii = (maxLength: number) => fc.string({ maxLength, unit: fc.constantFrom(..."abc ABC 019 WwMi .,?!/-\n") });
const pages = (text: string, options: string[] = []) => pagesOf({ text, pages: null, options });

/** Widths by Even's own @evenrealities/pretext 0.1.4. */
const REAL: [string, number][] = [
  ["Ship it?", 65],
  ["Storm warning for tonight. The harbour", 336],
  ["Ask the harbour master about our berth", 340],
  ["16:30 Call Ann: 50% off & 3 more!", 294],
  ["WWWWWWWWWW", 160],
  ['"Aye," (she said) [1/4] {x} ~ @home #7', 337],
];

test("words are never measured shorter than they are on the glasses", () => {
  for (const [text, real] of REAL) {
    const mine = widthOf(text);
    assert.ok(mine >= real && mine <= real * 1.12, `${text}: ${mine} for ${real}`);
  }
  assert.equal(widthOf(""), 0);
  assert.equal(widthOf("\u25a1"), 20, "what is not in the table counts as the widest");
});

test("text becomes printable ASCII", () => {
  assert.equal(toAscii("Caf\u00e9 \u201cr\u00e9sum\u00e9\u201d \u2014 done\u2026 \u{1F680}"), 'Cafe "resume" - done... ?');
  assert.equal(toAscii("a\tb\r\nc\rd \u2018e\u2019"), "a b\nc\nd 'e'");
});

test("wraps at spaces, keeps line breaks, and cuts only words that are wider than a line", () => {
  assert.deepEqual(wrap("3 new\ndeploy ok"), ["3 new", "deploy ok"]);
  assert.deepEqual(wrap("  spaces   between  words \n\n"), ["spaces between words"]);
  assert.deepEqual([wrap(""), wrap("\n \n")], [[], []]);
  assert.deepEqual(wrap("one two three", widthOf("one two")), ["one two", "three"]);
  fc.assert(
    fc.property(ascii(400), fc.integer({ min: 60, max: FULL }), (text, max) => {
      const lines = wrap(text, max);
      assert.ok(lines.every((line) => widthOf(line) <= max && line.trim() === line && line));
      assert.equal(lines.join("").replaceAll(" ", ""), text.replace(/\s/g, ""), "nothing is lost");
    }),
  );
});

test("cuts with two dots, and the dots fit too", () => {
  assert.deepEqual(fit("one two", 1), ["one two"]);
  assert.equal(clip("github", SIDE_W), "github");
  fc.assert(
    fc.property(ascii(600), fc.integer({ min: 1, max: 4 }), (text, count) => {
      const lines = fit(text, count);
      assert.ok(lines.length <= count && lines.every((line) => widthOf(line) <= FULL));
      assert.equal(lines.at(-1)?.endsWith("..") || false, wrap(text).length > count || Boolean(wrap(text).at(-1)?.endsWith("..")));
      assert.ok(widthOf(clip(text, SIDE_W)) <= SIDE_W);
    }),
  );
});

test("the right side grows with the options, and the text gets the rest", () => {
  assert.deepEqual([sideWidth([]), sideWidth(["Yes", "No"]), textWidth(["Yes", "No"])], [SIDE_W, SIDE_W, 412]);
  const widest = ["W".repeat(OPTION_MAX)];
  assert.equal(sideWidth(widest), widthOf(widest[0]) + 8);
  assert.ok(textWidth(widest) > 200 && textWidth(widest) + sideWidth(widest) < SCREEN_W);
  const text = "Build 42 passed all 318 tests. It changes the log and the billing page. Ship it?";
  assert.ok(pages(text, widest)[0].split("\n").length > pages(text, ["Yes"])[0].split("\n").length);
});

test("long text goes on to more pages, and nothing is lost", () => {
  const lines = (count: number) => Array.from({ length: count }, (_, i) => `${i}`).join("\n");
  assert.deepEqual([0, 1, 9, 10, 18, 19].map((count) => pages(lines(count)).length), [1, 1, 1, 2, 2, 3]);
  assert.deepEqual(pages(""), [""]);
  assert.equal(pages(lines(30), ["Yes"]).join("\n"), lines(30));
  assert.deepEqual(pagesOf({ text: "x", pages: ["its", "own"], options: [] }), ["its", "own"]);
  assert.equal(pages("Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. It can be undone for a day, and nobody is signed in right now. The last one took 3 tries, because the backup was still running. It is done now, and the next one starts in 40 minutes. Ship it?", ["Ship it", "Wait", "Ask later"]).length, 1, "a long question fits next to its options");
});

test("the title says who sent a card, and the right side when, or how much is on a list", () => {
  const card = { id: "c", source: "github", text: "Hi", pages: null, options: [], confirm: false, context: null, created_at: "2026-07-15T19:32:00Z" } as unknown as Card;
  const side = (fields: Partial<Card>, show = {}) => toScreen({ ...card, ...fields }, { ...TIME_STYLE, ...show }).side;
  assert.deepEqual(toScreen(card, TIME_STYLE), { id: "c", title: "github", pages: ["Hi"], side: ["19:32"], options: [], confirm: false, loops: false });
  assert.deepEqual(side({}, { timezone: "Europe/London" }), ["20:32"]);
  assert.deepEqual(side({}, { hours24: false }), ["7:32"]);
  const title = (fields: Partial<Card>) => toScreen({ ...card, ...fields }, TIME_STYLE).title;
  assert.equal(title({ source: "the-deploy-agent-of-caf\u00e9" }), "the-deploy-agent-of-cafe");
  assert.match(title({ source: "W".repeat(40) }), /^W+\.\.$/);
  assert.equal(title({ module: "search", source: "Web search", context: { asked: "When is\nhigh water?", answered: "" } }), "When is high water?");
  for (const context of [null, { asked: "" }]) assert.equal(title({ module: "search", source: "Web search", context }), "Web search");
  assert.deepEqual(side({ source: "To-do list", pages: ["- a\n- b", "- c"], context: [["1", "2"], ["3"]] }), ["3"]);
  for (const context of [[[]], null, { a: 1 }]) assert.deepEqual(side({ source: "Calendar", pages: ["Nothing"], context }), []);
});

test("a list: as many whole items on a page as fit, with their lines below each other", () => {
  const list = (...texts: string[]): Todo[] => texts.map((text, i) => ({ id: `${i}`, text, created_at: "" }));
  assert.deepEqual(todoPages([]), [{ text: "Nothing to do", ids: [] }]);
  assert.deepEqual(todoPages(list("Call the dentist about Tuesday", "Milk")), [{ text: "- Call the dentist about Tuesday\n- Milk", ids: ["0", "1"] }]);
  assert.deepEqual([9, 10].map((count) => todoPages(list(..."abcdefghij".slice(0, count))).map(({ ids }) => ids.length)), [[9], [9, 1]]);
  const long = "W".repeat(TODO_MAX);
  const [first, second, ...more] = listItem("- ", long);
  assert.ok(first.startsWith("- W") && second.startsWith("   W") && more.length === 1, "the widest to-do takes three lines");
  assert.deepEqual(todoPages(list("a", "b", long, long, long)).map(({ ids }) => ids.join("")), ["0123", "4"], "no item is split");
  for (const { text } of todoPages(list(long, long, long, long))) assert.ok(text.split("\n").length <= PAGE_LINES && text.split("\n").every((line) => widthOf(line) <= FULL));
  assert.equal(listItem("16:30 ", "word ".repeat(60), 2).length, 2);
  assert.deepEqual(listPages([]), []);
});
