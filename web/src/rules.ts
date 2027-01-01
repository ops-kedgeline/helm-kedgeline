// The glasses' own rules: what is on the screen, and what Next, Choose, Speak and Back do.
// How the real glasses' touch areas do them is not decided yet.
import { type Bar, type DeviceEvent, type InfoBarData, type ModuleId, NEXT_CARD, REMOTE_MOVES, type RemotePress, type ScreenCard, barParts, isQuestion } from "../../shared/contract.ts";
import type { Page } from "./render.ts";

export const CARD_S = 4;
export const ASK_S = 8;
export const READ = 20; // characters in a second
export const BAR_S = 10; // after the last press
export const TALK_S = 30;
export const HALF_HOUR_S = 5;
export const GLANCE_S = 3;
/** Since the light came on: what the info bar says, and how far the wearer has gone. */
export interface Look {
  infoBar: InfoBarData;
  left: number; // how many wait that the wearer has not gone past
  seen: string[]; // questions gone past
  some: boolean; // something was shown
  nth: number; // the last one gone to, of this many in the round
  of: number;
  counted: boolean; // what is lit is that one, and did not come by itself
}
/** What the wearer can speak about, and comes back to when they drop it. */
type Reading = { on: "card"; card: ScreenCard; page: number; look?: Look };
type Asking = { card: ScreenCard; option: number; look?: Look; listening?: true }; // listening: a remote takes down the answer
export type Screen =
  | Reading
  | { on: "nothing" }
  | { on: "bar"; look: Look; byItself?: true; asking?: true } // after a press, or by itself at a full or half hour. asking: for the next one
  | { on: "menu"; look: Look; option: number } // what the wheel on the bar opens
  | { on: "talk"; from?: Reading; look?: Look; module?: ModuleId } // about this, for this module, or something new
  | { on: "wait"; look?: Look } // for a quick answer to what was said
  | ({ on: "ask" } & Asking)
  | ({ on: "confirm" } & Asking);
type Without<T> = T extends unknown ? Omit<T, "event_id"> : never;
export type Report = Without<DeviceEvent>;
export interface Step {
  screen: Screen;
  report?: Report;
  look?: string[]; // ask what waits now, for the bar. These questions were gone past
  glance?: Look; // ask the server for the next one
  last?: Look; // nothing waits: show the last card again
  said?: { card_id?: string; page?: number; module?: ModuleId }; // send what was said, about this
  open?: ModuleId; // chosen in the menu
}

export type Button = "next" | "choose" | "speak" | "back";

export const DARK: Screen = { on: "nothing" };
/** This page of it. The last one of a question has the options. */
export const light = (card: ScreenCard, look?: Look, page = 0): Screen =>
  isQuestion(card) && page + 1 === card.pages.length ? { on: "ask", card, option: 0, look } : { on: "card", card, page, look };
/** Next stays in this card. */
export const hasMore = ({ card, page }: Reading) => card.loops || page + 1 < card.pages.length;
/** Shown again when nothing waits. Its other pages are gone by then. */
export const keep = (card: ScreenCard) => (card.id && !card.loops && !isQuestion(card) ? { ...card, pages: card.pages.slice(0, 1) } : null);
/** What can be chosen: the answers, and to go on while something else waits. */
export const choices = ({ card, look }: Asking) => (look && othersThan(look) > 0 ? [...card.options, NEXT_CARD] : card.options);
/** How many wait besides the question that is lit. */
const othersThan = ({ infoBar }: Look) => infoBar.questions + infoBar.cards - 1;
const SECONDS = { nothing: 0, card: CARD_S, bar: BAR_S, menu: ASK_S, wait: GLANCE_S, talk: TALK_S, ask: ASK_S, confirm: ASK_S };
/** `idle`: seconds since the last press. */
export function secondsLit(screen: Screen, idle = 0): number {
  if (screen.on === "bar") return screen.byItself ? HALF_HOUR_S : Math.max(0, BAR_S - idle);
  if (screen.on === "card") return Math.max(hasMore(screen) ? ASK_S : CARD_S, screen.card.pages[screen.page].length / READ);
  if ("listening" in screen && screen.listening) return TALK_S;
  if (screen.on === "ask") return Math.max(ASK_S, [screen.card.pages.at(-1), ...screen.card.options].join("|").length / READ);
  return SECONDS[screen.on];
}
/** The look after something came up that nobody counted. */
export const shown = (look: Look | undefined, card: ScreenCard) => look && { ...look, seen: isQuestion(card) ? [...look.seen, card.id!] : look.seen, some: true, counted: false };
/** The bar. Once everything that waits was gone past, the round begins again. */
export function open(infoBar: InfoBarData, seen: string[] = []) {
  const all = infoBar.questions + infoBar.cards;
  const round = all > seen.length ? seen : [];
  return { on: "bar" as const, look: { infoBar, left: all - round.length, seen: round, some: false, nth: round.length, of: all, counted: false } };
}
/** Out of what was lit: the bar stays until the wearer has pressed nothing for a while. What came by itself just goes dark. */
export function rest(look: Look | undefined, idle = 0, answered?: string | null): Step {
  if (!look || idle >= BAR_S) return { screen: DARK };
  return { screen: { on: "bar", look }, look: look.seen.filter((id) => id !== answered) };
}

/** The look of a card that came by itself. An open question is one of those that wait, a card is not. */
export function arrived(infoBar: InfoBarData, card: ScreenCard): Look {
  const look = shown(open(infoBar).look, card)!;
  const nth = look.seen.length;
  return { ...look, left: look.left - nth, nth, counted: nth > 0 };
}

/** The look after this card came up in it. */
export function past(look: Look, card: ScreenCard): Look {
  const { infoBar, left } = look;
  return { ...shown(look, card)!, infoBar: isQuestion(card) ? infoBar : { ...infoBar, cards: Math.max(0, infoBar.cards - 1) }, left: left - 1, nth: look.nth < look.of ? look.nth + 1 : 1, counted: true };
}

/** Past what is on the screen, to the next one that waits. */
export function next(look: Look | undefined): Step {
  if (!look) return { screen: DARK, look: [] };
  if (look.left > 0) return { screen: { on: "bar", look, asking: true }, glance: look };
  return look.some ? rest(look) : { screen: { on: "bar", look }, last: { ...look, some: true } };
}

/** From a question to the next one that waits. If all were gone past, the round begins again after it. */
function putOff(card: ScreenCard, look: Look): Step {
  const from = look.left > 0 ? look : { ...look, left: othersThan(look), seen: [card.id!], of: othersThan(look) + 1 };
  return { ...next(from), report: { type: "later", card_id: card.id! } };
}

/** `talk`: whether Speak listens, for when the info bar could not be had. Choose does what Speak does, but never speaks out of nowhere. */
export function press(screen: Screen, kind: Button, talk = true): Step {
  if (kind === "choose") {
    if (screen.on === "nothing") return { screen: DARK, look: [] };
    if (screen.on === "bar") return { screen: screen.look.infoBar.menu.length ? { on: "menu", look: screen.look, option: 0 } : { ...screen, byItself: undefined } };
    if (screen.on === "menu") return pick(screen);
    kind = "speak";
  }
  if (screen.on === "menu" && kind !== "speak") {
    const { look, option } = screen;
    return kind === "back" ? rest(look) : { screen: { ...screen, option: (option + 1) % look.infoBar.menu.length } };
  }
  if ("listening" in screen) screen = { ...screen, listening: undefined };
  if (screen.on === "nothing") return kind === "back" ? { screen: DARK } : { screen: kind === "speak" ? { on: "talk" } : DARK, look: [] };
  if (screen.on === "talk") return kind === "next" ? { screen } : kind === "speak" ? timeUp(screen) : screen.from ? { screen: screen.from } : rest(screen.look);
  if (screen.on === "wait") return kind === "back" ? rest(screen.look) : { screen }; // the glasses only look for an answer
  if (screen.on !== "ask" && screen.on !== "confirm") {
    const { look } = screen;
    if (screen.on === "card" && isQuestion(screen.card)) { // there is nothing to choose yet
      if (kind === "back") return { ...rest(look), report: { type: "later", card_id: screen.card.id! } };
      return { screen: kind === "next" ? light(screen.card, look, screen.page + 1) : screen };
    }
    if (kind === "speak" && (look?.infoBar.talk ?? talk)) return { screen: { on: "talk", from: screen.on === "card" ? screen : undefined, look } };
    if (kind !== "next" || screen.on === "menu") return screen.on === "bar" ? { screen: kind === "back" ? DARK : { ...screen } } : rest(look);
    return screen.on === "card" && hasMore(screen) ? { screen: { ...screen, page: (screen.page + 1) % screen.card.pages.length } } : next(look);
  }
  const { card, option } = screen;
  if (kind === "speak") {
    if (option === card.options.length) return putOff(card, screen.look!);
    if (screen.on === "ask" && card.confirm) return { screen: { ...screen, on: "confirm" } };
    return { ...rest(screen.look, 0, card.id), report: { type: "answer", card_id: card.id!, option } };
  }
  if (screen.on === "confirm") return { screen: kind === "back" ? { ...screen, on: "ask" } : screen };
  if (kind === "next") return { screen: { ...screen, option: (option + 1) % choices(screen).length } }; // round and round: only Back leaves
  return { ...rest(screen.look), report: { type: "later", card_id: card.id! } };
}

/** Something that asks wants words first. The rest just opens. */
function pick({ look, option }: Extract<Screen, { on: "menu" }>): Step {
  const { id, asks } = look.infoBar.menu[option];
  return asks ? { screen: { on: "talk", look, module: id } } : { screen: { on: "wait", look }, open: id };
}

const LATER_ON = "The answers come at the end of the question. Next for the rest of it.";
const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A press of the watch, or words typed into the text bar. They do what the buttons do. Gives the reason when it does nothing. */
export function remote(screen: Screen, { move, text = "" }: Omit<RemotePress, "id">, talk = true): Step | string {
  if (!REMOTE_MOVES.includes(move)) return "This page is older than the button you pressed. Reload it."; // not a guess: it could put a question off
  if (move === "next" || move === "back") return press(screen, move, talk);
  const unread = screen.on === "card" && isQuestion(screen.card); // the answers are on a later page
  if (move === "choose") {
    if (unread) return LATER_ON;
    const none = screen.on === "wait" || screen.on === "card" || (screen.on === "bar" && !screen.look.infoBar.menu.length);
    return none ? "There is nothing to choose." : press(screen, "choose", talk);
  }
  if (move === "listen") {
    if (screen.on === "ask" || screen.on === "confirm") return { screen: { ...screen, listening: true } };
    if (screen.on === "talk" || unread) return { screen: { ...screen } }; // lit for as long again
    return press(screen.on === "wait" ? DARK : screen, "speak", talk);
  }
  if (unread) return LATER_ON;
  if (screen.on === "ask" || screen.on === "confirm") {
    const words = plain(text);
    if (!words) return "Nothing was said, so nothing was chosen.";
    if (screen.on === "confirm") return words === "yes" ? press(screen, "speak") : words === "no" ? press(screen, "back") : "Say yes to send it, or no to go back.";
    const option = choices(screen).findIndex((name) => plain(name) === words);
    return option < 0 ? `“${text}” is not one of the answers.` : press({ ...screen, option }, "speak");
  }
  if (screen.on === "talk") return timeUp(screen);
  const opened = press(screen.on === "wait" ? DARK : screen, "speak", talk);
  return opened.screen.on === "talk" ? timeUp(opened.screen) : opened;
}

/** `idle`: seconds since the last press. */
export function timeUp(screen: Screen, idle = 0): Step {
  if (screen.on === "talk") {
    const { from, look, module } = screen;
    const said = from?.card.id ? { card_id: from.card.id, page: from.page } : module ? { module } : {};
    return { screen: { on: "wait", look }, said, ...(!look && { look: [] }) };
  }
  if (screen.on === "ask" || (screen.on === "card" && isQuestion(screen.card))) return { ...rest(screen.look, idle), report: { type: "timeout", card_id: screen.card.id! } };
  if (screen.on === "confirm") return { ...rest(screen.look, idle), report: { type: "later", card_id: screen.card.id! } };
  return screen.on === "bar" || screen.on === "nothing" ? { screen: DARK } : rest(screen.look, idle);
}

export function barOn(screen: Screen): Bar | null {
  return "look" in screen && screen.look ? barParts(screen.look.infoBar) : null;
}

/** Milliseconds until the next full or half hour here. */
export function untilHalfHour(now: Date): number {
  const half = 30 * 60_000;
  return half - ((now.getTime() - now.getTimezoneOffset() * 60_000) % half);
}

/** What is below the info bar. */
export function pageOn(screen: Screen): Page | null {
  if (screen.on === "nothing" || screen.on === "wait") return null;
  if (screen.on === "bar") return screen.byItself || !screen.look.infoBar.menu.length ? null : { text: "", side: [], wheel: true }; // by itself it stays as dark as can be
  if (screen.on === "menu") return { text: "", side: screen.look.infoBar.menu.map(({ name }) => name), chosen: screen.option, wheel: true };
  if (screen.on === "talk") return { text: screen.from?.card.id ? screen.from.card.pages[screen.from.page] : "", dim: true, side: ["choose = send"], mic: true };
  const { card, look } = screen;
  if (screen.on === "card") {
    const many = card.pages.length;
    const nth = look?.counted && look.of > 1 ? [`${look.nth}/${look.of}`] : [];
    return { text: card.pages[screen.page], side: [...card.side, ...nth, ...(many > 1 ? [`p. ${screen.page + 1}/${many}`] : [])] };
  }
  const text = card.pages.at(-1)!;
  if (screen.on === "ask") return { text, side: choices(screen), chosen: screen.option };
  return { text, side: ["Send?", card.options[screen.option], "choose = yes"], chosen: 1 };
}
