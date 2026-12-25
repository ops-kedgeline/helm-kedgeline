// Draws what the glasses draw, pixel for pixel: the emulator's text routine
// (dogica at 2x) and the layout in device/main.lua. No DOM in here.
import { ASK_LINES, CARD_LINES, type Line, OPTION_MAX, fit, toAscii, wrap } from "../../shared/contract.ts";
import font from "../../shared/dogica8.json";

export const SIZE = 256;
const LINE_HEIGHT = 22;
const ASCENT = 7; // height of "H"; text is placed by its top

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
export function render(lines: Line[]): Uint8Array {
  const pixels = new Uint8Array(SIZE * SIZE);
  const sized = lines.map((line) => (typeof line === "string" ? { text: line, size: 1 } : { text: line.big, size: 2 }));
  const rows = sized.reduce((sum, { size }) => sum + size, 0);
  // The glasses count pixels from 1, hence the -1 on both axes.
  let top = 128 - Math.floor((rows * LINE_HEIGHT) / 2) - 1;
  for (const { text, size } of sized) {
    const scale = 2 * size;
    let x = 128 - text.length * 4 * scale - 1;
    for (const char of text) {
      drawGlyph(pixels, char.charCodeAt(0), x, top + ASCENT * scale, scale);
      x += 8 * scale;
    }
    top += size * LINE_HEIGHT;
  }
  return pixels;
}

function drawGlyph(pixels: Uint8Array, code: number, x: number, baseline: number, scale: number) {
  const glyph = font.glyphs[code - font.first];
  if (!glyph) return;
  const [offset, width, height, , xOffset, yOffset] = glyph;
  for (let bit = 0; bit < width * height; bit++) {
    const at = (offset + (bit >> 3)) * 2;
    const byte = parseInt(font.bitmaps.slice(at, at + 2), 16);
    if (!(byte & (0x80 >> (bit & 7)))) continue;
    const left = x + (xOffset + (bit % width)) * scale;
    const upper = baseline + (yOffset + Math.floor(bit / width)) * scale;
    for (let dy = 0; dy < scale; dy++) {
      for (let dx = 0; dx < scale; dx++) {
        const px = left + dx;
        const py = upper + dy;
        if (px >= 0 && px < SIZE && py >= 0 && py < SIZE) pixels[py * SIZE + px] = 1;
      }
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
