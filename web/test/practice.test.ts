// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CONTROLS_DEFAULT, type Card, MIC, WATCH_DEFAULT, type Watch, barParts } from "../../shared/contract.ts";
import { ASK_S, CARD_S, CHIME_S, DARK, GLANCE_S, type Screen, TALK_S, WATCH_S, barOn, light, linesOn, open, past, press, secondsLit, shown, timeUp, untilHalfHour } from "../src/practice.ts";

const card = (fields: Partial<Card> = {}) => ({ id: "c", kind: "ask", text: "Ship it?", options: ["Yes", "No"], confirm: false, ...fields }) as Card;

it("keeps the times of the script on the glasses", () => {
  const lua = readFileSync(new URL("../../device/main.lua", import.meta.url), "utf8");
  expect(lua).toContain(`local CARD_S = ${CARD_S} `);
  expect(lua).toContain(`local ASK_S = ${ASK_S} `);
  expect(lua).toContain(`local WATCH_S = ${WATCH_S} `);
  expect(lua).toContain(`local TALK_S = ${TALK_S} `);
  expect(lua).toContain(`local CHIME_S = ${CHIME_S} `);
  expect(lua).toContain(`local GLANCE_S = ${GLANCE_S} `);
  expect([light(card({ kind: "info" })), light(card())].map(secondsLit)).toEqual([CARD_S, ASK_S]);
});

const watch: Watch = { show: WATCH_DEFAULT, utc: 1798148490, offset_min: 0, questions: 1, cards: 2, battery: 85, talk: true, controls: CONTROLS_DEFAULT };

it("Next goes through the options and then past the question, and only Speak answers", () => {
  const ask = light(card());
  const second = press(ask, "next").screen;
  expect(linesOn(second)).toEqual(["Ship it?", "> No"]);
  const later = { screen: DARK, report: { type: "later", card_id: "c" } };
  expect(press(second, "next")).toEqual(later);
  expect(press(second, "speak")).toEqual({ screen: DARK, report: { type: "answer", card_id: "c", option: 1 } });
  expect(press(ask, "back")).toEqual(later);
  expect(timeUp(ask)).toEqual({ screen: DARK, report: { type: "timeout", card_id: "c" } });
});

it("a question to confirm needs a second Speak, Next goes back to it, and time puts it off", () => {
  const second = press(light(card({ confirm: true })), "next").screen;
  const confirm = press(second, "speak").screen;
  expect(linesOn(confirm)).toEqual(["Send?", "No", "speak = yes"]);
  expect(press(confirm, "speak").report).toEqual({ type: "answer", card_id: "c", option: 1 });
  for (const kind of ["next", "back"] as const) expect(press(confirm, kind)).toEqual({ screen: second }); // at the same answer
  expect(timeUp(confirm)).toEqual({ screen: DARK, report: { type: "later", card_id: "c" } });
});

it("Next goes past a card that came by itself, and lights the bar in the dark", () => {
  const info = light(card({ kind: "info", text: "Hello" }));
  expect([linesOn(info), barOn(info)]).toEqual([["Hello"], []]);
  for (const kind of ["next", "back"] as const) {
    expect(press(info, kind)).toEqual({ screen: DARK });
  }
  expect(timeUp(info)).toEqual({ screen: DARK });
  expect([linesOn(DARK), barOn(DARK)]).toEqual([[], []]);
});

it("each press brings the next one that waits, below the bar, until none is left", () => {
  const bar = open(watch);
  expect(barOn(bar)).toEqual(barParts(watch));
  expect([linesOn(bar), secondsLit(bar)]).toEqual([[], WATCH_S]);
  expect(press(bar, "next")).toEqual({ screen: bar, glance: bar.look });
  expect(press(bar, "back")).toEqual({ screen: DARK });
  expect(timeUp(bar)).toEqual({ screen: DARK });

  let look = past(bar.look, card());
  expect([look.left, look.seen, look.watch.questions]).toEqual([2, ["c"], 1]); // it still waits for an answer
  expect(press(press(light(card(), look), "next").screen, "next")).toEqual({ screen: { on: "bar", look }, glance: look, report: { type: "later", card_id: "c" } });
  const info = card({ kind: "info", id: "i" });
  look = past(past(look, info), info);
  expect([look.left, look.seen, look.watch.cards]).toEqual([0, ["c"], 0]);
  expect(barOn(light(info, look))).toEqual(barParts({ ...watch, cards: 0 }));
  expect(press(light(info, look), "next")).toEqual({ screen: DARK });
  const { look: empty } = open({ ...watch, questions: 0, cards: 0 });
  expect(press({ on: "bar", look: empty }, "next")).toEqual({ screen: DARK, last: { ...empty, some: true } });
});

it("Speak talks: something new, or a reply to the card on the screen", () => {
  const { look } = open(watch);
  const info = card({ kind: "info" });
  expect(press(DARK, "speak")).toEqual({ screen: { on: "talk" }, look: true });
  expect(press({ on: "bar", look }, "speak")).toEqual({ screen: { on: "talk", look } });
  const reply = press(light(info, look), "speak").screen;
  expect(reply).toEqual({ on: "talk", from: light(info, look), look });
  expect([linesOn(reply), secondsLit(reply)]).toEqual([[MIC, "speak = send"], TALK_S]);
  for (const step of [press(reply, "next"), timeUp(reply)]) expect(step).toEqual({ screen: { on: "wait", look }, said: { card_id: "c" } });
  expect(press(reply, "back")).toEqual({ screen: light(info, look) }); // back to the card
  expect(press({ on: "talk", look }, "next").said).toEqual({});
  expect(press({ on: "talk", look }, "back")).toEqual({ screen: DARK });
  expect(press(press(light(info), "speak").screen, "next")).toEqual({ screen: { on: "wait" }, said: { card_id: "c" }, look: true }); // the bar was not up yet
  expect(press(light(info), "speak", false)).toEqual({ screen: DARK });
  const off = { ...look, watch: { ...watch, talk: false } };
  expect(press({ on: "bar", look: off }, "speak")).toEqual({ screen: DARK });
});

it("after sending, only the bar is lit for a moment", () => {
  const { look } = open(watch);
  const wait: Screen = { on: "wait", look };
  expect([linesOn(wait), barOn(wait), secondsLit(wait)]).toEqual([[], barParts(watch), 3]);
  expect(timeUp(wait)).toEqual({ screen: DARK });
  for (const kind of ["next", "speak"] as const) expect(press(wait, kind)).toEqual({ screen: wait });
  expect(press(wait, "back")).toEqual({ screen: DARK }); // out, as everywhere
});

it("scrolls round the to-do list, and a hold speaks about what is on the page", () => {
  const { look } = open(watch);
  const pages = [{ text: "- Buy batteries\n- Oil the wheel\n1/2", ids: ["a", "b"] }, { text: "- Call the harbour \n  master          \n2/2", ids: ["c"] }];
  const first: Screen = { on: "todo", pages, at: 0, look };
  const second = press(first, "next").screen;
  expect([linesOn(first), barOn(first), secondsLit(first)]).toEqual([["- Buy batteries", "- Oil the wheel", "1/2"], barParts(watch), ASK_S]);
  expect(linesOn(second)).toEqual(["- Call the harbour ", "  master          ", "2/2"]); // as the server laid them out
  expect(press(second, "next")).toEqual({ screen: first });
  for (const step of [press(first, "back"), timeUp(first)]) expect(step).toEqual({ screen: DARK });
  const talk = press(first, "speak").screen;
  expect(press(talk, "back")).toEqual({ screen: first });
  expect(press(talk, "next").said).toEqual({ todo_ids: ["a", "b"] });
});

it("shows a note from the server, and a hold on it says something new", () => {
  const note: Screen = { on: "note", text: "Agents are off", look: shown(open({ ...watch, questions: 0, cards: 0 }).look) };
  expect([linesOn(note), secondsLit(note)]).toEqual([["Agents are off"], ASK_S]);
  expect(press(note, "next")).toEqual({ screen: DARK });
  expect(press(press(note, "speak").screen, "next").said).toEqual({});
  expect(shown()).toBeUndefined();
});

it("shows only the time at a half hour, and a press goes on from there", () => {
  const clock: Screen = { on: "clock", watch: { ...watch, show: { ...watch.show, time: false } } };
  expect(barOn(clock)).toEqual(["21:41", ""]);
  expect(linesOn(clock)).toEqual([]);
  expect(secondsLit(clock)).toBe(10);
  expect(timeUp(clock)).toEqual({ screen: DARK });
  expect(press(clock, "back")).toEqual({ screen: DARK });
  expect(press(clock, "next")).toEqual({ screen: clock, look: true });
  expect(press(clock, "speak")).toEqual({ screen: { on: "talk" }, look: true });
});

it("knows how long it is until the next full or half hour", () => {
  expect(untilHalfHour(new Date(2026, 11, 24, 21, 59, 45))).toBe(15_000);
  expect(untilHalfHour(new Date(2026, 11, 24, 22, 0, 0))).toBe(1_800_000);
  expect(untilHalfHour(new Date(2026, 11, 24, 22, 29, 59, 900))).toBe(100);
});

it("has no style that hits a whole log entry by its kind", () => {
  const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  const kinds = [...readFileSync(new URL("../../shared/contract.ts", import.meta.url), "utf8").matchAll(/^ {4}\| "(\w+)"/gm)].map(([, kind]) => kind);
  expect(kinds).toContain("said");
  expect(kinds.filter((kind) => new RegExp(`(^|[\\s,])\\.${kind}\\b`, "m").test(css))).toEqual([]);
});

it("has nothing to go back from in the dark, and leaves the clock", () => {
  expect(press(DARK, "back")).toEqual({ screen: DARK });
  expect(press({ on: "clock", watch }, "back")).toEqual({ screen: DARK });
  expect(press(DARK, "next")).toEqual({ screen: DARK, look: true });
  expect(press(DARK, "speak")).toEqual({ screen: { on: "talk" }, look: true });
});

it("names the button that sends or confirms", () => {
  expect(linesOn({ on: "talk" })).toEqual([MIC, "speak = send"]);
  expect(linesOn(press(light(card({ confirm: true })), "speak").screen)).toEqual(["Send?", "Yes", "speak = yes"]);
});
