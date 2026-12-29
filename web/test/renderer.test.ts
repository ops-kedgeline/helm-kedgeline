// @vitest-environment node
import { readFileSync } from "node:fs";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { ICON, PAGE_LINES, type InfoBarData, barParts, fit, inWords, toAscii, wrap } from "../../shared/contract.ts";
import questions from "../../shared/fixtures/questions.json";
import fixtures from "../../shared/fixtures/wrap.json";
import { SIZE, confirmLines, lightScore, optionLines, render } from "../src/render.ts";
import drawn from "../../shared/fixtures/info-bar.json";
import cases from "./reference/cases.json";

const bars = drawn as { infoBar: InfoBarData; bar: string[] }[]; // JSON knows only strings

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

const WIDEST = fit("W".repeat(300), PAGE_LINES);
const LETTER_L = [...Array(8).fill("#....."), "######"];

describe("text", () => {
  it.each(fixtures)("fits $input", ({ input, ascii, wrap: wrapped, card }) => {
    expect(toAscii(input)).toBe(ascii);
    expect(wrap(ascii)).toEqual(wrapped);
    expect(fit(ascii, PAGE_LINES)).toEqual(card);
  });
});

describe("pixels", () => {
  it("draws a known glyph at the right place", () => {
    // "L" in text13.json: a stem of 9 rows, 1 dot wide
    const { left, top, rows } = picture(render(["L"]));
    expect({ left, top }).toEqual({ left: 128 - 4 - 1 + 1, top: 128 - 8 - 1 + 2 });
    expect(rows).toEqual(LETTER_L);
  });

  it("scores light as the mean of red, green and blue", () => {
    const lit = LETTER_L.join("").split("#").length - 1; // in one channel of three
    expect(lightScore(render(["L"]))).toBeCloseTo(lit / (256 * 256 * 3), 12);
    expect(lightScore(render([]))).toBe(0);
  });
});

it("writes the bar as the glasses do", () => {
  for (const { infoBar, bar } of bars) expect(barParts(infoBar)).toEqual(bar);
  const [{ infoBar }] = bars;
  expect(barParts({ ...infoBar, battery: null })).toEqual(["21:41", `${ICON.mail}4`]);
  expect(inWords(barParts(infoBar))).toBe("21:41, battery 85%, 4 waiting");
  expect(inWords(["", `${ICON.battery}7  ${ICON.noPhone}`])).toBe("battery 7%, no phone");
});

it("lights few dots: every stroke is one wide, and the 0 is empty", () => {
  const zero = picture(render([], ["0"])).rows;
  expect(zero).toEqual([".####.", ...Array(5).fill("#....#"), ".####."]);
  expect(lightScore(render(wrap("Call the dentist about Tuesday")))).toBeLessThan(0.0025); // 0.0038 with bold letters
});

it("keeps the bar inside the round display, and cards out of the bar", () => {
  const rows = (lines: string[], bar: string[]) => {
    const { top, rows } = picture(render(lines, bar));
    return [top, top + rows.length - 1];
  };
  // The SDK's own round layout keeps text 15 pixels from the edge.
  const outside = (lines: string[], bar: string[]) => [...render(lines, bar)].filter((lit, i) => lit && Math.hypot((i % SIZE) - 127.5, Math.floor(i / SIZE) - 127.5) > 113);
  const widest = ["23:59", `${ICON.battery}100  ${ICON.mail}9+`];
  expect(outside([], widest)).toEqual([]);
  expect(outside(WIDEST, [])).toEqual([]);
  for (const question of questions) expect(outside([...question.pages.at(-1)!.split("\n"), ...optionLines(question, 0)], [])).toEqual([]);
  expect(rows([], widest)[1]).toBeLessThan(42);
  expect(rows(WIDEST, [])[0]).toBeGreaterThan(42);
});

it("shows every option at once, with a mark at the chosen one", () => {
  const options = ["Yes", "Not now", "Later"];
  expect(optionLines({ options, rows: [1, 1, 1] }, 0)).toEqual(["> Yes    ", "  Not now", "  Later  "]);
  expect(optionLines({ options, rows: [2, 1] }, 1)).toEqual(["  Yes > Not now", "  Later        "]);
  expect(optionLines({ options: ["Yes", "No"], rows: [2] }, 1)).toEqual(["  Yes > No"]);
});

describe("against device/main.lua in the emulator", () => {
  it.each(cases)("$name", (reference) => {
    const { name, lines: text = [], options = [], rows = options.map(() => 1), press, bar } = reference as { name: string; lines?: string[]; options?: string[]; rows?: number[]; press?: string; bar?: number };
    const lines = bar !== undefined ? []
      : options.length === 0 ? text
      : press === "long" ? confirmLines(options[0])
      : [...text, ...optionLines({ options, rows }, press === "single" ? 1 : 0)];
    const png = PNG.sync.read(readFileSync(new URL(`./reference/${name}.png`, import.meta.url)));
    expect([png.width, png.height]).toEqual([SIZE, SIZE]);
    const mine = render(lines, bar !== undefined ? bars[bar].bar : ["--:--", `${ICON.battery}85`]);
    const different = [...mine.keys()].filter((i) => {
      const [r, g, b] = png.data.subarray(i * 4, i * 4 + 3);
      return r !== 0 || b !== 0 || g !== mine[i] * 255;
    });
    expect(different).toEqual([]);
    expect(mine.some(Boolean)).toBe(true);
  });
});
