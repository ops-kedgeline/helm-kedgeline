// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { Card } from "../../shared/contract.ts";
import { ASK_S, CARD_S, DARK, light, linesOn, press, type Screen, secondsLit, timeUp } from "../src/practice.ts";

const card = (fields: Partial<Card> = {}) => ({ id: "c", kind: "ask", text: "Ship it?", options: ["Yes", "No"], confirm: false, ...fields }) as Card;

it("keeps the times of the script on the glasses", () => {
  const lua = readFileSync(new URL("../../device/main.lua", import.meta.url), "utf8");
  expect(lua).toContain(`local CARD_S = ${CARD_S} `);
  expect(lua).toContain(`local ASK_S = ${ASK_S} `);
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

it("any press puts a card out, and only a short one asks for news in the dark", () => {
  const info: Screen = light(card({ kind: "info", text: "Hello" }));
  expect(linesOn(info)).toEqual(["Hello"]);
  for (const kind of ["single", "long", "double"] as const) expect(press(info, kind)).toEqual({ screen: DARK });
  expect(timeUp(info)).toEqual({ screen: DARK });
  expect(press(DARK, "single").glance).toBe(true);
  expect(press(DARK, "long")).toEqual({ screen: DARK });
  expect(linesOn(DARK)).toEqual([]);
});
