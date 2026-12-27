// @vitest-environment node
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { ASK_LINES, CARD_LINES, ICON, MAX_LIGHT, barParts, fit, inWords, toAscii, wrap } from "../../shared/contract.ts";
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

const LETTER_L = ["##.....", "##.....", "##.....", "##.....", "##.....", "##.....", "##.....", "##.....", "##....#", "#######"];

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
    // "L" in text13.json: a stem of 10 rows, 2 dots wide
    const { left, top, rows } = picture(render(["L"]));
    expect({ left, top }).toEqual({ left: 128 - 4 - 1 + 0, top: 128 - 8 - 1 + 1 });
    expect(rows).toEqual(LETTER_L);
  });

  it("scores light as the mean of red, green and blue", () => {
    const lit = LETTER_L.join("").split("#").length - 1; // in one channel of three
    expect(lightScore(render(["L"]))).toBeCloseTo(lit / (256 * 256 * 3), 12);
    expect(lightScore(render([]))).toBe(0);
  });

  it("stays within the light limit, however full a card is", () => {
    const fullest = Math.max(...Array.from({ length: 95 }, (_, i) => lightScore(render(cardLines(String.fromCharCode(33 + i).repeat(80))))));
    expect(fullest).toBeGreaterThan(MAX_LIGHT / 2);
    expect(fullest).toBeLessThan(2 * MAX_LIGHT);
  });
});

it("writes the bar as the glasses do", () => {
  for (const { watch, bar } of watches) {
    expect(barParts(watch)).toEqual(bar);
    expect(lightScore(render([], bar))).toBeLessThan(MAX_LIGHT / 4);
  }
  const [{ watch }] = watches;
  expect(barParts({ ...watch, battery: null })).toEqual(["21:41", "", `${ICON.question}1`, `${ICON.card}3`]);
  expect(inWords(barParts(watch))).toBe("21:41, battery 85%, 1 question, 3 cards");
  expect(inWords(["", ICON.noPhone, ICON.nothing, `${ICON.card}1`])).toBe("no phone, nothing waits, 1 card");
});

it("keeps the bar inside the round display, and cards out of the bar", () => {
  const rows = (lines: string[], bar: string[]) => {
    const { top, rows } = picture(render(lines, bar));
    return [top, top + rows.length - 1];
  };
  // The SDK's own round layout keeps text 15 pixels from the edge.
  const outside = (lines: string[], bar: string[]) => [...render(lines, bar)].filter((lit, i) => lit && Math.hypot((i % SIZE) - 127.5, Math.floor(i / SIZE) - 127.5) > 113);
  const widest = ["23:59", `${ICON.battery}100`, `${ICON.question}9+`, `${ICON.card}9+`];
  expect(outside([], widest)).toEqual([]);
  expect(outside(cardLines("W".repeat(80)), [])).toEqual([]);
  expect(rows([], widest)[1]).toBeLessThan(52);
  expect(rows(cardLines("W".repeat(80)), [])[0]).toBeGreaterThan(52);
});

describe("against device/main.lua in the emulator", () => {
  it.each(cases)("$name", (reference) => {
    const { name, text = "", options = [], press, watch } = reference as { name: string; text?: string; options?: string[]; press?: string; watch?: number };
    const lines = watch !== undefined ? []
      : options.length === 0 ? cardLines(text)
      : press === "long" ? confirmLines(options[0])
      : askLines(text, options[press === "single" ? 1 : 0]);
    const png = PNG.sync.read(readFileSync(new URL(`./reference/${name}.png`, import.meta.url)));
    expect([png.width, png.height]).toEqual([SIZE, SIZE]);
    const mine = render(lines, watch !== undefined ? watches[watch].bar : []);
    const different = [...mine.keys()].filter((i) => {
      const [r, g, b] = png.data.subarray(i * 4, i * 4 + 3);
      return r !== 0 || b !== 0 || g !== mine[i] * 255;
    });
    expect(different).toEqual([]);
    expect(mine.some(Boolean)).toBe(true);
  });
});
