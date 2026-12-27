// The glasses' own rules, as in device/main.lua: what is on the screen, and what a press does.
import { type Card, type DeviceEvent, MIC, type Watch, barParts } from "../../shared/contract.ts";
import { askLines, cardLines, confirmLines } from "./render.ts";

export const CARD_S = 4;
export const ASK_S = 8;
export const WATCH_S = 4;
export const TALK_S = 30;
export const CHIME_S = 10;
export type Press = "single" | "long" | "double";
/** Since a press in the dark lit the bar: what the bar says, and how far the wearer has gone. */
export interface Look {
  watch: Watch;
  left: number; // how many wait that the wearer has not gone past
  seen: string[]; // questions gone past
  some: boolean; // something was shown
}
export type Screen =
  | { on: "nothing" }
  | { on: "bar"; look: Look }
  | { on: "clock"; watch: Watch } // the time by itself, at a full or half hour
  | { on: "card"; card: Card; look?: Look }
  | { on: "talk"; card?: Card; look?: Look } // a reply to this card, or something new
  | { on: "ask" | "confirm"; card: Card; option: number; look?: Look };
type Without<T> = T extends unknown ? Omit<T, "event_id"> : never;
export type Report = Without<DeviceEvent>;
export interface Step {
  screen: Screen;
  report?: Report;
  look?: true; // light the bar
  glance?: Look; // ask the server for the next one
  last?: Look; // nothing waits: show the last card again
  said?: { card?: Card }; // send what was said
}

export const DARK: Screen = { on: "nothing" };
export const light = (card: Card, look?: Look): Screen => (card.kind === "ask" ? { on: "ask", card, option: 0, look } : { on: "card", card, look });
export const secondsLit = ({ on }: Screen) => (on === "card" ? CARD_S : on === "bar" ? WATCH_S : on === "talk" ? TALK_S : on === "clock" ? CHIME_S : ASK_S);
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

export function press(screen: Screen, kind: Press): Step {
  if (screen.on === "clock" && kind === "double") return { screen: DARK };
  if (screen.on === "nothing" || screen.on === "clock") return { screen: kind === "long" ? { on: "talk" } : screen, look: true };
  if (screen.on === "talk") return kind === "double" ? { screen: DARK } : timeUp(screen);
  if (screen.on === "bar" || screen.on === "card") {
    if (kind === "long" && screen.look?.watch.talk !== false) return { screen: { on: "talk", card: screen.on === "card" ? screen.card : undefined, look: screen.look } };
    return kind === "single" ? next(screen.look) : { screen: DARK };
  }
  const { card, option } = screen;
  if (kind === "long") {
    if (screen.on === "ask" && card.confirm) return { screen: { ...screen, on: "confirm" } };
    return { screen: DARK, report: { type: "answer", card_id: card.id, option } };
  }
  if (kind === "single" && screen.on === "ask" && option + 1 < card.options.length) return { screen: { ...screen, option: option + 1 } };
  return { ...(kind === "single" && screen.on === "ask" ? next(screen.look) : { screen: DARK }), report: { type: "later", card_id: card.id } };
}

export function timeUp(screen: Screen): Step {
  if (screen.on === "talk") return { screen: DARK, said: { card: screen.card } };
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

export function linesOn(screen: Screen): string[] {
  if (screen.on === "nothing" || screen.on === "bar" || screen.on === "clock") return [];
  if (screen.on === "talk") return [MIC, "press = send"];
  if (screen.on === "card") return cardLines(screen.card.text);
  const option = screen.card.options[screen.option];
  return screen.on === "ask" ? askLines(screen.card.text, option) : confirmLines(option);
}
