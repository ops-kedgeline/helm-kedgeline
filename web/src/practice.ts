// The glasses' own rules, as in device/main.lua: what is on the screen, and what Next, Speak and Back do.
// Which press or tap of the real glasses does which of them is left out here.
import { type DeviceEvent, type InfoBarData, MIC, REMOTE_MOVES, type Move, type RemotePress, type ScreenCard, barParts, isQuestion } from "../../shared/contract.ts";
import { confirmLines, optionLines } from "./render.ts";

export const CARD_S = 4;
export const ASK_S = 8;
export const READ = 20; // characters in a second
export const BAR_S = 4;
export const TALK_S = 30;
export const HALF_HOUR_S = 5;
export const GLANCE_S = 3;
/** Since the light came on: what the info bar says, and how far the wearer has gone. */
export interface Look {
  infoBar: InfoBarData;
  left: number; // how many wait that the wearer has not gone past
  seen: string[]; // questions gone past
  some: boolean; // something was shown
}
/** What the wearer can speak about, and comes back to when they drop it. */
type Reading = { on: "card"; card: ScreenCard; page: number; look?: Look };
type Asking = { card: ScreenCard; option: number; look?: Look; listening?: true }; // listening: a remote takes down the answer
export type Screen =
  | Reading
  | { on: "nothing" }
  | { on: "bar"; look: Look; byItself?: true } // after a press, or by itself at a full or half hour
  | { on: "talk"; from?: Reading; look?: Look } // about this, or something new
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
  said?: { card_id?: string; page?: number }; // send what was said, about this
}

export const DARK: Screen = { on: "nothing" };
/** This page of it. The last one of a question has the options. */
export const light = (card: ScreenCard, look?: Look, page = 0): Screen =>
  isQuestion(card) && page + 1 === card.pages.length ? { on: "ask", card, option: 0, look } : { on: "card", card, page, look };
/** Next stays in this card. */
export const hasMore = ({ card, page }: Reading) => card.loops || page + 1 < card.pages.length;
/** Shown again when nothing waits. Its other pages are gone by then. */
export const keep = (card: ScreenCard) => (card.id && !card.loops && !isQuestion(card) ? { ...card, pages: card.pages.slice(0, 1) } : null);
const SECONDS = { nothing: 0, card: CARD_S, bar: BAR_S, wait: GLANCE_S, talk: TALK_S, ask: ASK_S, confirm: ASK_S };
export function secondsLit(screen: Screen): number {
  if (screen.on === "bar" && screen.byItself) return HALF_HOUR_S;
  if (screen.on === "card") return Math.max(hasMore(screen) ? ASK_S : CARD_S, screen.card.pages[screen.page].length / READ);
  if ("listening" in screen && screen.listening) return TALK_S;
  if (screen.on === "ask") return Math.max(ASK_S, [screen.card.pages.at(-1), ...screen.card.options].join("|").length / READ);
  return SECONDS[screen.on];
}
/** The look after something came up that nobody counted. */
export const shown = (look: Look | undefined, card: ScreenCard) => look && { ...look, seen: isQuestion(card) ? [...look.seen, card.id!] : look.seen, some: true };
export const open = (infoBar: InfoBarData) => ({ on: "bar" as const, look: { infoBar, left: infoBar.questions + infoBar.cards, seen: [], some: false } });

/** The look of a card that came by itself. An open question is one of those that wait, a card is not. */
export function arrived(infoBar: InfoBarData, card: ScreenCard): Look {
  const look = shown(open(infoBar).look, card)!;
  return { ...look, left: look.left - look.seen.length };
}

/** The look after this card came up in it. */
export function past(look: Look, card: ScreenCard): Look {
  const { infoBar, left } = look;
  return { ...shown(look, card)!, infoBar: isQuestion(card) ? infoBar : { ...infoBar, cards: Math.max(0, infoBar.cards - 1) }, left: left - 1 };
}

/** Past what is on the screen, to the next one that waits. */
export function next(look: Look | undefined): Step {
  if (!look) return { screen: DARK };
  if (look.left > 0) return { screen: { on: "bar", look }, glance: look };
  return look.some ? { screen: DARK } : { screen: DARK, last: { ...look, some: true } };
}

/** `talk`: whether Speak listens, for when the info bar could not be had. */
export function press(screen: Screen, kind: Exclude<Move, "none">, talk = true): Step {
  if ("listening" in screen) screen = { ...screen, listening: undefined };
  if (screen.on === "nothing") return kind === "back" ? { screen: DARK } : { screen: kind === "speak" ? { on: "talk" } : DARK, look: true };
  if (screen.on === "talk") return kind === "back" ? { screen: screen.from ?? DARK } : timeUp(screen);
  if (screen.on === "wait") return { screen: kind === "back" ? DARK : screen }; // the glasses only look for an answer
  if (screen.on !== "ask" && screen.on !== "confirm") {
    const { look } = screen;
    if (screen.on === "card" && isQuestion(screen.card)) { // there is nothing to choose yet, so Speak goes on too
      if (kind === "back") return { screen: DARK, report: { type: "later", card_id: screen.card.id! } };
      return { screen: light(screen.card, look, screen.page + 1) };
    }
    if (kind === "speak" && (look?.infoBar.talk ?? talk)) return { screen: { on: "talk", from: screen.on === "bar" ? undefined : screen, look } };
    if (kind !== "next") return { screen: DARK };
    return screen.on === "card" && hasMore(screen) ? { screen: { ...screen, page: (screen.page + 1) % screen.card.pages.length } } : next(look);
  }
  const { card, option } = screen;
  if (kind === "speak") {
    if (screen.on === "ask" && card.confirm) return { screen: { ...screen, on: "confirm" } };
    return { screen: DARK, report: { type: "answer", card_id: card.id!, option } };
  }
  if (screen.on === "confirm") return { screen: { ...screen, on: "ask" } };
  if (kind === "next" && option + 1 < card.options.length) return { screen: { ...screen, option: option + 1 } };
  return { ...(kind === "next" ? next(screen.look) : { screen: DARK }), report: { type: "later", card_id: card.id! } };
}

const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A press of a remote, which does what the buttons do. Gives the reason when it does nothing. */
export function remote(screen: Screen, { move, text = "" }: Omit<RemotePress, "id">, talk = true): Step | string {
  if (!REMOTE_MOVES.includes(move)) return "This page is older than the button you pressed. Reload it."; // not a guess: it could put a question off
  if (move === "next" || move === "back") return press(screen, move, talk);
  const unread = screen.on === "card" && isQuestion(screen.card); // the answers are on a later page
  if (move === "choose") return screen.on === "ask" || screen.on === "confirm" || unread ? press(screen, "speak", talk) : "There is nothing to choose.";
  if (move === "listen") {
    if (screen.on === "ask" || screen.on === "confirm") return { screen: { ...screen, listening: true } };
    if (screen.on === "talk" || unread) return { screen: { ...screen } }; // lit for as long again
    return press(screen.on === "wait" ? DARK : screen, "speak", talk);
  }
  if (unread) return "The answers come at the end of the question. Next for the rest of it.";
  if (screen.on === "ask" || screen.on === "confirm") {
    const words = plain(text);
    if (!words) return "Nothing was said, so nothing was chosen.";
    if (screen.on === "confirm") return words === "yes" ? press(screen, "speak") : words === "no" ? press(screen, "back") : "Say yes to send it, or no to go back.";
    const option = screen.card.options.findIndex((name) => plain(name) === words);
    return option < 0 ? `“${text}” is not one of the answers.` : press({ ...screen, option }, "speak");
  }
  if (screen.on === "talk") return timeUp(screen);
  const opened = press(screen.on === "wait" ? DARK : screen, "speak", talk);
  return opened.screen.on === "talk" ? timeUp(opened.screen) : opened;
}

export function timeUp(screen: Screen): Step {
  if (screen.on === "talk") {
    const { from, look } = screen;
    const said = from?.card.id ? { card_id: from.card.id, page: from.page } : {};
    return { screen: { on: "wait", look }, said, ...(!look && { look: true }) };
  }
  if (screen.on === "ask" || (screen.on === "card" && isQuestion(screen.card))) return { screen: DARK, report: { type: "timeout", card_id: screen.card.id! } };
  if (screen.on === "confirm") return { screen: DARK, report: { type: "later", card_id: screen.card.id! } };
  return { screen: DARK };
}

export function barOn(screen: Screen): string[] {
  return "look" in screen && screen.look ? barParts(screen.look.infoBar) : [];
}

/** Milliseconds until the next full or half hour here. */
export function untilHalfHour(now: Date): number {
  const half = 30 * 60_000;
  return half - ((now.getTime() - now.getTimezoneOffset() * 60_000) % half);
}

export function linesOn(screen: Screen): string[] {
  if (screen.on === "nothing" || screen.on === "bar" || screen.on === "wait") return [];
  if (screen.on === "talk") return [MIC, "speak = send"];
  if (screen.on === "card") return screen.card.pages[screen.page].split("\n");
  const { card, option } = screen;
  return screen.on === "ask" ? [...card.pages.at(-1)!.split("\n"), ...optionLines(card, option)] : confirmLines(card.options[option], "speak = yes");
}
