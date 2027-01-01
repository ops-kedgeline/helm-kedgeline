// Where everything goes on the G2's display, as boxes and pictures. The glasses take 8 boxes of text and 4
// pictures at once, and have one font. No DOM in here.
import { type Bar, EDGE, LINE_H, PAGE_TOP, SCREEN_H, SCREEN_W, sideWidth, widthOf } from "../../shared/contract.ts";

/** What is below the info bar. */
export interface Page {
  text: string;
  dim?: boolean; // the text is only there to remember what this is about
  side: string[]; // next to it. The first is bright, or else the chosen one
  chosen?: number;
  mic?: boolean;
  wheel?: boolean; // opens the menu
}
export interface Box {
  x: number;
  y: number;
  text: string;
  dim: boolean;
  frame?: number; // around it, so many dots wide
}
export interface Picture {
  name: "battery" | "mail" | "mic" | "wheel";
  x: number;
  y: number;
  size: number;
}
export const BOXES_MAX = 8;
export const PICTURES_MAX = 4;
const CHOICE_H = 36;
const ICON = 20;
const MIC = 40;
const WHEEL = 112;

export function draw(page: Page | null, bar: Bar | null): { boxes: Box[]; pictures: Picture[] } {
  const boxes: Box[] = [];
  const pictures: Picture[] = [];
  if (bar?.time) boxes.push({ x: EDGE, y: 0, text: bar.time, dim: true });
  let right = SCREEN_W - EDGE;
  for (const [name, text] of [["mail", bar?.waiting], ["battery", bar?.battery]] as const) {
    if (!text) continue;
    const x = right - widthOf(text);
    boxes.push({ x, y: 0, text, dim: true });
    pictures.push({ name, x: x - ICON - 4, y: 3, size: ICON });
    right = x - ICON - 18;
  }
  if (!page) return { boxes, pictures };
  const { text, dim = false, side, chosen, mic, wheel } = page;
  if (wheel) pictures.push({ name: "wheel", x: (SCREEN_W - WHEEL) / 2, y: PAGE_TOP + (SCREEN_H - PAGE_TOP - WHEEL) / 2, size: WHEEL });
  if (text) boxes.push({ x: EDGE, y: PAGE_TOP, text, dim });
  const wide = sideWidth(chosen === undefined ? [] : side);
  const x = SCREEN_W - EDGE - wide;
  if (mic) pictures.push({ name: "mic", x, y: PAGE_TOP, size: MIC });
  const top = PAGE_TOP + (mic ? MIC + 8 : 0);
  side.forEach((line, i) => {
    const bright = i === (chosen ?? 0) && !mic;
    boxes.push({ x, y: top + i * (chosen === undefined ? LINE_H : CHOICE_H), text: line, dim: !bright, ...(i === chosen && { frame: wide }) });
  });
  return { boxes, pictures };
}
