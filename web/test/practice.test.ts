// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { type Card, WATCH_DEFAULT } from "../../shared/contract.ts";
import { ASK_S, CARD_S, DARK, light, linesOn, press, type Screen, WATCH_S, secondsLit, timeUp } from "../src/practice.ts";

const card = (fields: Partial<Card> = {}) => ({ id: "c", kind: "ask", text: "Ship it?", options: ["Yes", "No"], confirm: false, ...fields }) as Card;

it("keeps the times of the script on the glasses", () => {
  const lua = readFileSync(new URL("../../device/main.lua", import.meta.url), "utf8");
  expect(lua).toContain(`local CARD_S = ${CARD_S} `);
  expect(lua).toContain(`local ASK_S = ${ASK_S} `);
  expect(lua).toContain(`local WATCH_S = ${WATCH_S} `);
  expect([light(card({ kind: "info" })), light(card())].map(secondsLit)).toEqual([CARD_S, ASK_S]);
});

it("only a hold answers, and options go round", () => {
  const ask = light(card());
  const second = press(ask, "single").screen;
  expect(linesOn(second)).toEqual(["Ship it?", "> No"]);
  expect(press(second, "single")).toEqual({ screen: ask });
  expect(press(second, "long")).toEqual({ screen: DARK, report: { type: "answer", card_id: "c", option: 1 } });
  expect(press(ask, "double")).toEqual({ screen: DARK, report: { type: "later", card_id: "c" } });
  expect(timeUp(ask)).toEqual({ screen: DARK, report: { type: "timeout", card_id: "c" } });
});

it("a question to confirm needs a second hold, and anything else puts it off", () => {
  const confirm = press(light(card({ confirm: true })), "long").screen;
  expect(linesOn(confirm)).toEqual(["Send?", "Yes", "hold = yes"]);
  expect(press(confirm, "long").report).toEqual({ type: "answer", card_id: "c", option: 0 });
  for (const step of [press(confirm, "single"), press(confirm, "double"), timeUp(confirm)]) {
    expect(step).toEqual({ screen: DARK, report: { type: "later", card_id: "c" } });
  }
});

it("any press puts a card out, and any press in the dark lights the watch", () => {
  const info: Screen = light(card({ kind: "info", text: "Hello" }));
  expect(linesOn(info)).toEqual(["Hello"]);
  for (const kind of ["single", "long", "double"] as const) expect(press(info, kind)).toEqual({ screen: DARK });
  expect(timeUp(info)).toEqual({ screen: DARK });
  for (const kind of ["single", "long", "double"] as const) expect(press(DARK, kind)).toEqual({ screen: DARK, look: true });
  expect(linesOn(DARK)).toEqual([]);
});

it("a short press on the watch goes on to what waits, and it goes out by itself", () => {
  const watch: Screen = { on: "watch", watch: { show: WATCH_DEFAULT, utc: 1798148490, offset_min: 0, questions: 0, cards: 2, battery: 85 } };
  expect(linesOn(watch)).toEqual([{ big: "21:41" }, "Thu 24 Dec", "battery 85%", "2 cards"]);
  expect(secondsLit(watch)).toBe(WATCH_S);
  expect(press(watch, "single")).toEqual({ screen: DARK, glance: true });
  for (const kind of ["long", "double"] as const) expect(press(watch, kind)).toEqual({ screen: DARK });
  expect(timeUp(watch)).toEqual({ screen: DARK });
});
