// The glasses' own rules, as in device/main.lua: what is on the screen, and what a press does.
import type { Card, DeviceEvent } from "../../shared/contract.ts";
import { askLines, cardLines, confirmLines } from "./render.ts";

export const CARD_S = 4;
export const ASK_S = 8;
export type Press = "single" | "long" | "double";
export type Screen =
  | { on: "nothing" }
  | { on: "card"; text: string }
  | { on: "ask" | "confirm"; card: Card; option: number };
type Without<T> = T extends unknown ? Omit<T, "event_id"> : never;
export type Report = Without<DeviceEvent>;
export interface Step {
  screen: Screen;
  report?: Report;
  glance?: true; // ask the server what is waiting
}

export const DARK: Screen = { on: "nothing" };
export const light = (card: Card): Screen => (card.kind === "ask" ? { on: "ask", card, option: 0 } : { on: "card", text: card.text });
export const secondsLit = (screen: Screen) => (screen.on === "card" ? CARD_S : ASK_S);

export function press(screen: Screen, kind: Press): Step {
  if (screen.on === "nothing") return kind === "single" ? { screen, glance: true } : { screen };
  if (screen.on === "card") return { screen: DARK };
  const { card, option } = screen;
  if (kind === "long") {
    if (screen.on === "ask" && card.confirm) return { screen: { ...screen, on: "confirm" } };
    return { screen: DARK, report: { type: "answer", card_id: card.id, option } };
  }
  if (kind === "single" && screen.on === "ask") return { screen: { ...screen, option: (option + 1) % card.options.length } };
  return { screen: DARK, report: { type: "later", card_id: card.id } };
}

export function timeUp(screen: Screen): Step {
  if (screen.on === "ask") return { screen: DARK, report: { type: "timeout", card_id: screen.card.id } };
  if (screen.on === "confirm") return { screen: DARK, report: { type: "later", card_id: screen.card.id } };
  return { screen: DARK };
}

export function linesOn(screen: Screen): string[] {
  if (screen.on === "nothing") return [];
  if (screen.on === "card") return cardLines(screen.text);
  const option = screen.card.options[screen.option];
  return screen.on === "ask" ? askLines(screen.card.text, option) : confirmLines(option);
}
