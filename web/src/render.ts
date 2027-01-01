// Where everything goes on the G2's display, as boxes and pictures. The glasses take 8 boxes of text and 4
// pictures at once, and have one font. No DOM in here.
import { type Bar, EDGE, LINE_H, PAGE_TOP, SCREEN_W, clip, sideWidth, widthOf } from "../../shared/contract.ts";

/** What is below the info bar. */
export interface Page {
  text: string;
  dim?: boolean; // the text is only there to remember what this is about
  side: string[]; // next to it, or in its place when there is no text
  chosen?: number; // of those, in a frame
  mic?: boolean;
}
export interface Box {
  x: number;
  y: number;
  text: string;
  dim: boolean;
  frame?: number; // around it, so many dots wide
}
export interface Picture {
  name: "battery" | "mail" | "mic";
  x: number;
  y: number;
  size: number;
  times?: number; // so many next to each other, in one picture
}
export const BOXES_MAX = 8;
export const PICTURES_MAX = 4;
const CHOICE_H = 36;
const ICON = 20;
const MAILS_MAX = 5; // that many envelopes also stand for more
export const MAIL_W = ICON + 5; // with the space after it
const MIC = 40;
const SPACE = 16; // between two things on the info bar

export function draw(page: Page | null, bar: Bar | null): { boxes: Box[]; pictures: Picture[] } {
  const boxes: Box[] = [];
  const pictures: Picture[] = [];
  if (bar) drawBar(bar, boxes, pictures);
  if (!page) return { boxes, pictures };
  const { text, dim = false, side, chosen, mic } = page;
  if (text) boxes.push({ x: EDGE, y: PAGE_TOP, text, dim });
  const wide = sideWidth(chosen === undefined ? [] : side);
  const x = text || chosen === undefined ? SCREEN_W - EDGE - wide : EDGE + 10;
  if (mic) pictures.push({ name: "mic", x, y: PAGE_TOP, size: MIC });
  const top = PAGE_TOP + (mic ? MIC + 8 : 0);
  side.forEach((line, i) => {
    boxes.push({ x, y: top + i * (chosen === undefined ? LINE_H : CHOICE_H), text: line, dim: i !== chosen, ...(i === chosen && { frame: wide }) });
  });
  return { boxes, pictures };
}

/** Time and battery on the left, then the title of what is lit, and on the right what Next brings and an envelope for
 *  each one after that. A question with four choices leaves three boxes for all of it. */
function drawBar({ time, battery, now, next, more }: Bar, boxes: Box[], pictures: Picture[]): void {
  let left = EDGE;
  const first = battery ? padded(time ? `${time}  ` : "", ICON + 4) : time;
  if (first) {
    boxes.push({ x: left, y: 0, text: first + battery, dim: true });
    if (battery) pictures.push({ name: "battery", x: left + widthOf(first) - ICON - 4, y: 3, size: ICON });
    left += widthOf(first + battery) + SPACE;
  }
  let right = SCREEN_W - EDGE;
  if (more) {
    const times = Math.min(more, MAILS_MAX);
    right -= times * MAIL_W;
    pictures.push({ name: "mail", x: right, y: 3, size: ICON, times });
    right -= SPACE / 2;
  }
  const room = right - left;
  if (next) {
    const text = clip(next, now ? Math.max(room * 0.4, room - widthOf(now) - SPACE) : room);
    right -= widthOf(text);
    boxes.push({ x: right, y: 0, text, dim: true });
    right -= SPACE;
  }
  if (now) boxes.push({ x: left, y: 0, text: clip(now, right - left), dim: false });
}
/** With spaces after it that leave room for a picture. */
const padded = (text: string, room: number) => text + " ".repeat(Math.ceil(room / widthOf(" ")));
