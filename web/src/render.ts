// Draws what the glasses draw, pixel for pixel: the letters and layout in device/main.lua. No DOM in here.
import { ASK_LINES, CARD_LINES, OPTION_MAX, SMALL, fit, toAscii, wrap } from "../../shared/contract.ts";
import text from "../../shared/text13.json";

export const SIZE = 256;
const LINE_HEIGHT = 16;
const ROWS = [18, 32]; // where the bar's two rows go, from the top

export function cardLines(text: string): string[] {
  return fit(toAscii(text), CARD_LINES);
}

export function askLines(question: string, option: string): string[] {
  return [...fit(toAscii(question), ASK_LINES), `> ${toAscii(option)}`];
}

/** `hint` says what sends it. The glasses name the press that is set to do so, a hold at first. */
export function confirmLines(option: string, hint = "hold = yes"): string[] {
  return ["Send?", toAscii(option), hint];
}

/** One byte per pixel, 1 where the green channel is lit. */
export function render(lines: string[], bar: string[] = []): Uint8Array {
  const pixels = new Uint8Array(SIZE * SIZE);
  // The glasses count pixels from 1, hence the -1 on both axes.
  const write = (line: string, middle: number, top: number, letter: (char: string, x: number, y: number) => void) =>
    [...line].forEach((char, i) => letter(char, middle - 1 - line.length * 4 + i * 8, top - 1));
  bar.forEach((part, i) =>
    write(part, 128, ROWS[i], (char, x, y) => drawRows(pixels, SMALL[char], x, y)));
  const first = 128 - Math.floor((lines.length * LINE_HEIGHT) / 2);
  lines.forEach((line, row) =>
    write(line, 128, first + row * LINE_HEIGHT, (char, x, y) => {
      const at = (char.charCodeAt(0) - 32) * 26;
      drawRows(pixels, text.hex.slice(at, at + 26), x, y);
    }));
  return pixels;
}

/** A picture 8 dots wide, two hex digits a row. */
function drawRows(pixels: Uint8Array, rows: string, x: number, y: number) {
  for (let bit = 0; bit < rows.length * 4; bit++) {
    if (parseInt(rows[bit >> 2], 16) & (8 >> (bit & 3))) pixels[(y + (bit >> 3)) * SIZE + x + (bit % 8)] = 1;
  }
}

/** Mean of R, G and B over the whole picture: 0 is black, 1 is all white. */
export function lightScore(pixels: Uint8Array): number {
  let lit = 0;
  for (const pixel of pixels) lit += pixel;
  return lit / (SIZE * SIZE * 3);
}

/** Characters the font lacks, which show as "?". */
export function replacedCount(text: string): number {
  const marks = (s: string) => s.split("?").length - 1;
  return marks(toAscii(text)) - marks(text);
}

/** How many lines the text needs before anything is cut. */
export function linesNeeded(text: string): number {
  return wrap(toAscii(text)).length;
}

/** What is wrong with a set of options, or null. */
export function optionsProblem(options: string[]): string | null {
  const shown = options.map((option) => toAscii(option).trim());
  if (shown.some((option) => option === "")) return "Fill in every option.";
  const long = shown.find((option) => option.length > OPTION_MAX);
  if (long) return `“${long}” is ${long.length} characters. An option can have ${OPTION_MAX}.`;
  if (new Set(shown).size < shown.length) return "Two options are the same.";
  return null;
}
