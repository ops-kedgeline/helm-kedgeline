// The glasses' own rules, as in device/main.lua: what is on the screen, and what a press does.
import { CONTROLS_DEFAULT, type Card, type Controls, type DeviceEvent, type Input, MIC, type TodoPage, type Watch, barParts, isTap, sendHint } from "../../shared/contract.ts";
import { askLines, cardLines, confirmLines } from "./render.ts";

export const CARD_S = 4;
export const ASK_S = 8;
export const WATCH_S = 4;
export const TALK_S = 30;
export const CHIME_S = 10;
export const GLANCE_S = 3;
export type Press = "single" | "long" | "double";
/** Since a press in the dark lit the bar: what the bar says, and how far the wearer has gone. */
export interface Look {
  watch: Watch;
  left: number; // how many wait that the wearer has not gone past
  seen: string[]; // questions gone past
  some: boolean; // something was shown
}
/** What the wearer can speak about, and comes back to when they drop it. */
type Topic =
  | { on: "card"; card: Card; look?: Look }
  | { on: "note"; text: string; look?: Look } // from the server, such as why nothing happened
  | { on: "todo"; pages: TodoPage[]; at: number; look?: Look };
type Asking = { card: Card; option: number; look?: Look };
export type Screen =
  | Topic
  | { on: "nothing" }
  | { on: "bar"; look: Look }
  | { on: "clock"; watch: Watch } // the time by itself, at a full or half hour
  | { on: "talk"; from?: Topic; look?: Look } // about this, or something new
  | { on: "wait"; look?: Look } // for a quick answer to what was said
  | ({ on: "ask" } & Asking)
  | ({ on: "confirm" } & Asking);
type Without<T> = T extends unknown ? Omit<T, "event_id"> : never;
export type Report = Without<DeviceEvent>;
export interface Step {
  screen: Screen;
  report?: Report;
  look?: true; // light the bar
  glance?: Look; // ask the server for the next one
  last?: Look; // nothing waits: show the last card again
  said?: { card_id?: string; todo_ids?: string[] }; // send what was said, about this
}

export const DARK: Screen = { on: "nothing" };
export const light = (card: Card, look?: Look): Screen => (card.kind === "ask" ? { on: "ask", card, option: 0, look } : { on: "card", card, look });
const SECONDS = { nothing: 0, card: CARD_S, note: ASK_S, todo: ASK_S, bar: WATCH_S, wait: GLANCE_S, talk: TALK_S, clock: CHIME_S, ask: ASK_S, confirm: ASK_S };
export const secondsLit = ({ on }: Screen) => SECONDS[on];
/** The look after something came up that nobody counted. */
export const shown = (look?: Look) => look && { ...look, some: true };
export const open = (watch: Watch) => ({ on: "bar" as const, look: { watch, left: watch.questions + watch.cards, seen: [], some: false } });

/** The look after this card came up in it. */
export function past({ watch, left, seen }: Look, card: Card): Look {
  const ask = card.kind === "ask";
  return { watch: ask ? watch : { ...watch, cards: Math.max(0, watch.cards - 1) }, left: left - 1, seen: ask ? [...seen, card.id] : seen, some: true };
}

/** Past what is on the screen, to the next one that waits. */
export function next(look: Look | undefined): Step {
  if (!look) return { screen: DARK };
  if (look.left > 0) return { screen: { on: "bar", look }, glance: look };
  return look.some ? { screen: DARK } : { screen: DARK, last: { ...look, some: true } };
}

/** What this does on this screen, or null for nothing. Any press of the button in the dark lights the bar, because
 *  it wakes the glasses before they know which one it is. A tap never answers a question. */
export function pressOf(screen: Screen, input: Input, controls: Controls): Press | null {
  const kind = ({ none: null, next: "single", speak: "long", back: "double" } as const)[controls[input]];
  if (screen.on === "nothing" && kind !== "long") return !isTap(input) || kind === "single" ? "single" : null;
  if (isTap(input) && kind === "long" && (screen.on === "ask" || screen.on === "confirm")) return null;
  return kind;
}

/** `talk`: whether a hold listens, for a card that came by itself. Otherwise the bar knows. */
export function press(screen: Screen, kind: Press, talk = true): Step {
  if (screen.on === "clock" && kind === "double") return { screen: DARK };
  if (screen.on === "nothing" || screen.on === "clock") return { screen: kind === "long" ? { on: "talk" } : screen, look: true };
  if (screen.on === "talk") return kind === "double" ? { screen: screen.from ?? DARK } : timeUp(screen);
  if (screen.on === "wait") return { screen: kind === "double" ? DARK : screen }; // the glasses only look for an answer
  if (screen.on !== "ask" && screen.on !== "confirm") {
    const { look } = screen;
    if (kind === "long" && (look?.watch.talk ?? talk)) return { screen: { on: "talk", from: screen.on === "bar" ? undefined : screen, look } };
    if (kind !== "single") return { screen: DARK };
    return screen.on === "todo" ? { screen: { ...screen, at: (screen.at + 1) % screen.pages.length } } : next(look);
  }
  const { card, option } = screen;
  if (kind === "long") {
    if (screen.on === "ask" && card.confirm) return { screen: { ...screen, on: "confirm" } };
    return { screen: DARK, report: { type: "answer", card_id: card.id, option } };
  }
  if (screen.on === "confirm") return { screen: { ...screen, on: "ask" } };
  if (kind === "single" && option + 1 < card.options.length) return { screen: { ...screen, option: option + 1 } };
  return { ...(kind === "single" ? next(screen.look) : { screen: DARK }), report: { type: "later", card_id: card.id } };
}

export function timeUp(screen: Screen): Step {
  if (screen.on === "talk") {
    const { from, look } = screen;
    const said = from?.on === "card" ? { card_id: from.card.id } : from?.on === "todo" ? { todo_ids: from.pages[from.at].ids } : {};
    return { screen: { on: "wait", look }, said, ...(!look && { look: true }) };
  }
  if (screen.on === "ask") return { screen: DARK, report: { type: "timeout", card_id: screen.card.id } };
  if (screen.on === "confirm") return { screen: DARK, report: { type: "later", card_id: screen.card.id } };
  return { screen: DARK };
}

export function barOn(screen: Screen): string[] {
  if (screen.on === "clock") return barParts({ ...screen.watch, show: { ...screen.watch.show, time: true, battery: false, waiting: false } });
  return "look" in screen && screen.look ? barParts(screen.look.watch) : [];
}

/** Milliseconds until the next full or half hour here. */
export function untilHalfHour(now: Date): number {
  const half = 30 * 60_000;
  return half - ((now.getTime() - now.getTimezoneOffset() * 60_000) % half);
}

export function linesOn(screen: Screen, controls = CONTROLS_DEFAULT): string[] {
  if (screen.on === "nothing" || screen.on === "bar" || screen.on === "wait" || screen.on === "clock") return [];
  if (screen.on === "talk") return [MIC, sendHint(controls)];
  if (screen.on === "card") return cardLines(screen.card.text);
  if (screen.on === "note") return screen.text.split("\n");
  if (screen.on === "todo") return screen.pages[screen.at].text.split("\n");
  const option = screen.card.options[screen.option];
  return screen.on === "ask" ? askLines(screen.card.text, option) : confirmLines(option, controls);
}
