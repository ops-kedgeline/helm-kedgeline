// @vitest-environment node
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { ASK_LINES, CARD_LINES, ICON, MAX_LIGHT, fit, inWords, toAscii, watchLines, wrap } from "../../shared/contract.ts";
import fixtures from "../../shared/fixtures/wrap.json";
import { SIZE, askLines, cardLines, confirmLines, lightScore, linesNeeded, optionsProblem, render, replacedCount } from "../src/render.ts";
import watches from "../../shared/fixtures/watch.json";
import cases from "./reference/cases.json";

/** The lit pixels as rows of # and . cut to the area that holds them. */
function picture(pixels: Uint8Array): { left: number; top: number; rows: string[] } {
  const lit = [...pixels.keys()].filter((i) => pixels[i]);
  const xs = lit.map((i) => i % SIZE);
  const ys = lit.map((i) => Math.floor(i / SIZE));
  const [left, right] = [Math.min(...xs), Math.max(...xs)];
  const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
  const rows = [];
  for (let y = top; y <= bottom; y++) {
    rows.push(Array.from({ length: right - left + 1 }, (_, i) => (pixels[y * SIZE + left + i] ? "#" : ".")).join(""));
  }
  return { left, top, rows };
}

describe("text", () => {
  it.each(fixtures)("fits $input", ({ input, ascii, wrap: wrapped, card, ask }) => {
    expect(toAscii(input)).toBe(ascii);
    expect(wrap(ascii)).toEqual(wrapped);
    expect(fit(ascii, CARD_LINES)).toEqual(card);
    expect(fit(ascii, ASK_LINES)).toEqual(ask);
    expect(cardLines(input)).toEqual(card);
    expect(askLines(input, "Yes")).toEqual([...ask, "> Yes"]);
    expect(linesNeeded(input)).toBe(wrapped.length);
  });

  it("counts characters the font lacks, but not real question marks", () => {
    expect(replacedCount("Ship it?")).toBe(0);
    expect(replacedCount("Café “done” 🚀?")).toBe(1);
  });

  it("finds bad options", () => {
    expect(optionsProblem(["Yes", "No"])).toBeNull();
    expect(optionsProblem(["exactly11ch", "No"])).toBeNull();
    expect(optionsProblem(["twelve chars", "No"])).toContain("12 characters");
    expect(optionsProblem(["Yes", " "])).toBe("Fill in every option.");
    expect(optionsProblem(["Yes", "Yes "])).toBe("Two options are the same.");
  });
});

describe("pixels", () => {
  it("draws a known glyph at the right place", () => {
    // "L" in dogica8.json: 4 by 7 dots, two dots in. Each dot is 2 by 2 pixels.
    const { left, top, rows } = picture(render(["L"]));
    expect({ left, top }).toEqual({ left: 128 - 8 - 1 + 4, top: 128 - 11 - 1 });
    expect(rows).toEqual([...Array(12).fill("##......"), ...Array(2).fill("########")]);
  });

  it("scores light as the mean of red, green and blue", () => {
    // "L" lights 10 dots of 4 pixels, in one channel of three.
    expect(lightScore(render(["L"]))).toBeCloseTo(40 / (256 * 256 * 3), 12);
    expect(lightScore(render([]))).toBe(0);
  });

  it("can go over the light limit", () => {
    // battery-rules.md gives 1.94% for a full card of W.
    expect(lightScore(render(cardLines("WWWWWWWWWWWWW ".repeat(6))))).toBeCloseTo(0.0194, 4);
    expect(lightScore(render(cardLines("B".repeat(52))))).toBeGreaterThan(MAX_LIGHT);
  });
});

it("writes the watch as the glasses do", () => {
  for (const { watch, lines } of watches) expect(watchLines(watch)).toEqual(lines);
  const [{ watch }] = watches;
  expect(watchLines({ ...watch, battery: null })).toEqual(["21:41", "Thu 24 Dec", `${ICON.question}1 ${ICON.card}3`]);
  for (const { lines } of watches) expect(lightScore(render(lines, "corner"))).toBeLessThan(MAX_LIGHT);
});

it("fills the battery by its charge, and says the signs in words", () => {
  const { watch } = watches[0];
  const level = (battery: number) => ICON.battery.indexOf(watchLines({ ...watch, battery, show: { ...watch.show, time: false, date: false, waiting: false } })[0]);
  expect([0, 1, 34, 35, 68, 69, 100].map(level)).toEqual([0, 1, 1, 2, 2, 3, 3]);
  expect(watchLines({ ...watch, battery: 64 }).map(inWords)).toEqual(["21:41", "Thu 24 Dec", "battery 2 of 3, questions 1, cards 3"]);
  expect(inWords(`${ICON.nothing} ${ICON.noPhone}`)).toBe("nothing waits, no phone");
});

it("keeps the watch in the upper right, inside the round display", () => {
  const { left, top } = picture(render(["21:41"], "corner"));
  expect(left).toBeGreaterThan(SIZE / 2);
  expect(top).toBeLessThan(SIZE / 4);
  // The SDK's own round layout keeps text 15 pixels from the edge.
  const outside = (lines: string[]) => [...render(lines, "corner")].filter((lit, i) => lit && Math.hypot((i % SIZE) - 127.5, Math.floor(i / SIZE) - 127.5) > 113);
  for (const { lines } of watches) expect(outside(lines)).toEqual([]);
  expect(outside(["23:59", "Wed 30 Sep", `${ICON.battery[3]} ${ICON.question}99+ ${ICON.card}99+`])).toEqual([]);
});

describe("against device/main.lua in the emulator", () => {
  it.each(cases)("$name", (reference) => {
    const { name, text = "", options = [], press, watch } = reference as { name: string; text?: string; options?: string[]; press?: string; watch?: number };
    const lines = watch !== undefined ? watchLines(watches[watch].watch)
      : options.length === 0 ? cardLines(text)
      : press === "long" ? confirmLines(options[0])
      : askLines(text, options[press === "single" ? 1 : 0]);
    const png = PNG.sync.read(readFileSync(new URL(`./reference/${name}.png`, import.meta.url)));
    expect([png.width, png.height]).toEqual([SIZE, SIZE]);
    const mine = render(lines, watch !== undefined ? "corner" : "middle");
    const different = [...mine.keys()].filter((i) => {
      const [r, g, b] = png.data.subarray(i * 4, i * 4 + 3);
      return r !== 0 || b !== 0 || g !== mine[i] * 255;
    });
    expect(different).toEqual([]);
    expect(mine.some(Boolean)).toBe(true);
  });
});
