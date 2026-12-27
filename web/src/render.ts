// Draws what the glasses draw, pixel for pixel: the emulator's text routine
// (dogica at 2x) and the layout in device/main.lua. No DOM in here.
import { ASK_LINES, CARD_LINES, ICONS, OPTION_MAX, fit, toAscii, wrap } from "../../shared/contract.ts";
import font from "../../shared/dogica8.json";

export const SIZE = 256;
const LINE_HEIGHT = 22;
const ASCENT = 7; // height of "H"; text is placed by its top
const SCALE = 2;
// The watch sits in the upper right. The display is round, so its corners can't be used
const LEFT = 24, RIGHT = 214, TOP = 56;

export function cardLines(text: string): string[] {
  return fit(toAscii(text), CARD_LINES);
}

export function askLines(question: string, option: string): string[] {
  return [...fit(toAscii(question), ASK_LINES), `> ${toAscii(option)}`];
}

export function confirmLines(option: string): string[] {
  return ["Send?", toAscii(option), "hold = yes"];
}

export type Place = "middle" | "corner"; // cards and questions, or the watch

/** One byte per pixel, 1 where the green channel is lit. */
export function render(lines: string[], place: Place = "middle"): Uint8Array {
  const pixels = new Uint8Array(SIZE * SIZE);
  const first = place === "corner" ? TOP : 128 - Math.floor((lines.length * LINE_HEIGHT) / 2);
  lines.forEach((line, row) => {
    const start = place === "corner" ? Math.max(LEFT, RIGHT - line.length * 16) : 128 - line.length * 8;
    // The glasses count pixels from 1, hence the -1 on both axes.
    const top = first - 1 + row * LINE_HEIGHT;
    [...line].forEach((char, i) => {
      const x = start - 1 + i * 16;
      if (char in ICONS) drawIcon(pixels, ICONS[char], x, top);
      else drawGlyph(pixels, char.charCodeAt(0), x, top + ASCENT * SCALE);
    });
  });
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
    dot(pixels, x + (xOffset + (bit % width)) * SCALE, baseline + (yOffset + Math.floor(bit / width)) * SCALE);
  }
}

function drawIcon(pixels: Uint8Array, rows: string, x: number, y: number) {
  for (let bit = 0; bit < rows.length * 4; bit++) {
    if (parseInt(rows[bit >> 2], 16) & (8 >> (bit & 3))) dot(pixels, x + (bit % 8) * SCALE, y + (bit >> 3) * SCALE);
  }
}

function dot(pixels: Uint8Array, left: number, upper: number) {
  for (let dy = 0; dy < SCALE; dy++) {
    for (let dx = 0; dx < SCALE; dx++) {
      const px = left + dx;
      const py = upper + dy;
      if (px >= 0 && px < SIZE && py >= 0 && py < SIZE) pixels[py * SIZE + px] = 1;
    }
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
