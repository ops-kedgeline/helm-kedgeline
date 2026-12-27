// Draws what the glasses draw, pixel for pixel: the emulator's text routine
// (dogica for the bar) and the letters and layout in device/main.lua. No DOM in here.
import { ASK_LINES, CARD_LINES, ICONS, OPTION_MAX, fit, toAscii, wrap } from "../../shared/contract.ts";
import font from "../../shared/dogica8.json";
import text from "../../shared/text13.json";

export const SIZE = 256;
const LINE_HEIGHT = 16;
const ASCENT = 7; // height of "H"; text is placed by its top
// Where the bar's parts go, from the middle and from the top: along the round edge
const ARC = [[0, 18], [-54, 42], [0, 34], [54, 42]];

export function cardLines(text: string): string[] {
  return fit(toAscii(text), CARD_LINES);
}

export function askLines(question: string, option: string): string[] {
  return [...fit(toAscii(question), ASK_LINES), `> ${toAscii(option)}`];
}

export function confirmLines(option: string): string[] {
  return ["Send?", toAscii(option), "hold = yes"];
}

/** One byte per pixel, 1 where the green channel is lit. */
export function render(lines: string[], bar: string[] = []): Uint8Array {
  const pixels = new Uint8Array(SIZE * SIZE);
  // The glasses count pixels from 1, hence the -1 on both axes.
  const write = (line: string, middle: number, top: number, letter: (char: string, x: number, y: number) => void) =>
    [...line].forEach((char, i) => letter(char, middle - 1 - line.length * 4 + i * 8, top - 1));
  bar.forEach((part, i) =>
    write(part, 128 + ARC[i][0], ARC[i][1], (char, x, y) => (char in ICONS ? drawRows(pixels, ICONS[char], x, y) : drawGlyph(pixels, char.charCodeAt(0), x, y + ASCENT))));
  const first = 128 - Math.floor((lines.length * LINE_HEIGHT) / 2);
  lines.forEach((line, row) =>
    write(line, 128, first + row * LINE_HEIGHT, (char, x, y) => {
      const at = (char.charCodeAt(0) - 32) * 26;
      drawRows(pixels, text.hex.slice(at, at + 26), x, y);
    }));
  return pixels;
}

function drawGlyph(pixels: Uint8Array, code: number, x: number, baseline: number) {
  const glyph = font.glyphs[code - font.first];
  if (!glyph) return;
  const [offset, width, height, , xOffset, yOffset] = glyph;
  for (let bit = 0; bit < width * height; bit++) {
    const at = (offset + (bit >> 3)) * 2;
    const byte = parseInt(font.bitmaps.slice(at, at + 2), 16);
    if (!(byte & (0x80 >> (bit & 7)))) continue;
    const start = (baseline + yOffset + Math.floor(bit / width)) * SIZE + x + xOffset + (bit % width);
    pixels[start] = pixels[start + 1] = 1; // the glasses make each stroke of this font a pixel wider
  }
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
