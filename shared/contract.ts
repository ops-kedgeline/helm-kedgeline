// The contract every part shares.
// Plain erasable TypeScript: runs in Node 24 without a build step.

// All that the round display holds below the info bar. Every module fills it before it turns a page.
export const PAGE_LINES = 10;
export const COLS = 23; // characters on a line
export const END_COLS = 20; // on the first and the last line, where the display is narrower
export const CARD_PAGES = 3; // longer text is cut, and kept whole for the web app
export const CARD_LINES = (PAGE_LINES - 1) * CARD_PAGES; // the last line of each says 1/3
export const OPTION_MAX = END_COLS - 2; // a whole line, next to its mark

export type Urgency = "low" | "normal" | "high";
export type Status =
  | "queued" // waiting to be sent to the glasses now
  | "held" // waits for the next glance
  | "delivered" // shown on the glasses
  | "answered" // questions only
  | "dismissed" // closed by the user without an answer
  | "expired" // passed expires_at with no answer
  | "dropped"; // the gate threw it away; kept in history

/** Whoever puts cards on the screen. Each has a class in server/src/modules/ and a switch in FEATURES. */
export const MODULES = ["agents", "webhooks", "todo", "calendar", "helper"] as const;
export type ModuleId = (typeof MODULES)[number];

/** What a module publishes. With options it is a question, and stays open until it is answered. */
export interface Card {
  id: string;
  module: ModuleId; // gets the wearer's response
  source: string; // who is behind it: "github", "deploy-agent", ...
  text: string; // ASCII, already fits
  pages: string[] | null; // when the module lays out its own, such as a list. The wearer can go round them
  body: string | null; // full text, for the web app only
  options: string[]; // none, or 1 to 3
  confirm: boolean; // questions: choosing has to be confirmed
  context: unknown; // from the publisher, and given back with every response. null = none
  urgency: Urgency;
  status: Status;
  gate_reason: string; // why the gate chose this, in plain words
  answer: number | null; // index into options
  answered_via: "glasses" | "web" | null;
  repeats: number; // duplicates merged into this card
  created_at: string; // ISO 8601, UTC
  delivered_at: string | null;
  answered_at: string | null;
  expires_at: string | null;
}
export const isQuestion = (card: Pick<Card, "options">) => card.options.length > 0;

/** What the glasses get of a card. */
export interface ScreenCard {
  id: string | null; // null = a note from the server, such as why nothing happened
  pages: string[]; // each at most PAGE_LINES, as they are shown. A question's options are below the last
  options: string[];
  rows: number[]; // how many of the options are side by side on each line
  confirm: boolean;
  loops: boolean; // after the last page comes the first, not the next card
}

/** The last choice of a question while something else waits. The server keeps a line free for it. */
export const NEXT_CARD = "Next card";
const QUESTION_LINES = PAGE_LINES - 1;

/** How a question's options share the screen with `lines` lines of text: a line for each while there is room,
 *  else side by side, on as few lines as it takes. Gives how many go on each line. */
export function optionRows(options: string[], lines: number): number[] {
  const ways = [[[]], [[1]], [[1, 1], [2]], [[1, 1, 1], [2, 1], [1, 2], [3]]][options.length];
  const fit = ways.filter((rows) => {
    const left = [...options];
    return rows.every((count) => left.splice(0, count).reduce((sum, option) => sum + 3 + option.length, -1) <= END_COLS);
  });
  return fit.find((rows) => lines + rows.length <= QUESTION_LINES) ?? fit.at(-1) ?? ways[0];
}

/** A card's text as the glasses show it, page by page. A page that has more after it ends in 1/3. The last
 *  one of a question has the options too, and the end of the text above them. */
export function pagesOf({ text, pages, options }: Pick<Card, "text" | "pages" | "options">): string[] {
  if (pages) return pages;
  const lines = wrap(text);
  const last = options.length ? QUESTION_LINES - optionRows(options, PAGE_LINES).length : PAGE_LINES; // the most that fits above the options
  if (lines.length <= last) return [lines.join("\n")];
  const each = PAGE_LINES - 1;
  const count = options.length ? 1 + Math.ceil((lines.length - last) / each) : Math.ceil(lines.length / each);
  const end = options.length ? Math.min((count - 1) * each, lines.length - 2) : Infinity; // options are never on their own
  return Array.from({ length: count }, (_, i) => {
    if (i * each >= end || i === count - 1 && options.length) return lines.slice(end).join("\n");
    return [...lines.slice(i * each, Math.min((i + 1) * each, end)), `${i + 1}/${count}`].join("\n");
  });
}
export function toScreen(card: Card): ScreenCard {
  const pages = pagesOf(card);
  return {
    id: card.id, pages, options: card.options, rows: optionRows(card.options, pages.at(-1)!.split("\n").length), confirm: card.confirm, loops: card.pages !== null,
  };
}

/** What the wearer did with a card, or said with none on the screen. Goes back to whoever published the card. */
export interface Response {
  id: string;
  created_at: string;
  option: string | null; // chosen
  text: string | null; // spoken
  card: Pick<Card, "id" | "module" | "source" | "text" | "body"> | null; // null = something new
  context: unknown; // the card's. For the to-do list TodoContext, for the calendar CalendarContext
}
export const WORDS_MAX = 500; // characters in one go

export interface Rule {
  source?: string; // exact match, case ignored
  urgency?: Urgency;
  contains?: string; // in text or body, case ignored
  action: "now" | "hold" | "drop";
}

export interface GateSettings {
  rules: Rule[]; // first match wins
  quiet: { start: string; end: string; timezone: string } | null; // "22:00", "07:00", IANA name
  max_now_per_hour: number;
}

/** What the wearer can do with a hand, in the order the glasses get them: the button, then taps on the frame. */
export const INPUTS = ["press", "hold", "double_press", "tap", "double_tap", "triple_tap"] as const;
export type Input = (typeof INPUTS)[number];
/** What one of them does. The glasses get its place in this list.
 *  next = on to the next one, option or page; speak = talk, or choose an answer; back = out. */
export const MOVES = ["none", "next", "speak", "back"] as const;
export type Move = (typeof MOVES)[number];
/** What a remote, such as a watch, can press. choose = Speak on a question, and nothing elsewhere. listen = light the
 *  microphone, because the remote is about to take down words. speak = here they are. */
export const REMOTE_MOVES = ["next", "back", "choose", "listen", "speak"] as const;
export interface RemotePress {
  id: number; // rises with every press
  move: (typeof REMOTE_MOVES)[number];
  text?: string; // with speak, always. On a question it names the answer
}
export type Controls = Record<Input, Move>;
export const CONTROLS_DEFAULT: Controls = { press: "next", hold: "speak", double_press: "back", tap: "none", double_tap: "next", triple_tap: "back" };
/** A knock counts as a tap, so a tap never answers a question. */
export const isTap = (input: Input) => input.endsWith("tap");

/** Why the glasses could not be used like this, or null. */
export function controlsProblem(controls: Controls): string | null {
  if (!INPUTS.some((input) => !isTap(input) && controls[input] === "speak")) return "The button needs a way to speak and choose. Taps can't answer questions.";
  if (!INPUTS.some((input) => !isTap(input) && controls[input] === "next")) return "The button needs a way to go to the next one.";
  return null;
}

/** The info bar: up whenever the glasses are lit, and all that a press in the dark shows. At least one row is on. */
export interface InfoBarSettings {
  time: boolean;
  hours24: boolean;
  battery: boolean;
  waiting: boolean; // how many questions and cards wait
  chime: boolean; // it lights up by itself at every full and half hour
  timezone: string; // IANA name
  controls: Controls; // as chosen, also while taps are switched off
}
export const INFO_BAR_DEFAULT: InfoBarSettings = { time: true, hours24: true, battery: true, waiting: true, chime: true, timezone: "UTC", controls: CONTROLS_DEFAULT };

/** What can be switched on and off, and how it starts. A new feature gets a line here, and starts off. */
export const FEATURES = { agents: true, webhooks: true, todo: false, calendar: false, helper: false, taps: false, remote: false };
export type Feature = keyof typeof FEATURES;
export type Features = Record<Feature, boolean>;

/** What the glasses need to draw the info bar by themselves. */
export interface InfoBarData {
  show: InfoBarSettings;
  utc: number; // seconds since 1970
  offset_min: number; // from UTC to the wearer's time, right now
  questions: number; // open ones a further press can bring up
  cards: number; // held for the next look
  battery: number | null; // as last reported; the glasses use their own reading
  talk: boolean; // speaking is possible, see canTalk
  controls: Controls; // what counts now: taps do nothing while they are switched off
}

export type DeviceEvent = { event_id: string } & (
  | { type: "delivered"; card_id: string; battery?: number }
  | { type: "timeout"; card_id: string } // a question went dark unanswered
  | { type: "later"; card_id: string } // the wearer went past a question
  | { type: "answer"; card_id: string; option: number }
  | { type: "said"; text: string; card_id?: string; page?: number } // no card = something new. Pages count from 0
  | { type: "status"; battery: number }
);

/** The answer to a DeviceEvent. */
export interface EventReply {
  applied: boolean; // false for a repeat
  card?: ScreenCard; // to show right away, such as the to-do list, or why nothing happened
}

export interface Todo {
  id: string;
  text: string; // ASCII, no line breaks, fits TODO_LINES
  created_at: string;
}
/** What comes with a response from the to-do list. */
export interface TodoContext {
  todos: Pick<Todo, "id" | "text">[]; // the list when the wearer spoke
  on: string[]; // the ids on the page they were at
}

/** Something in the wearer's calendar. */
export interface CalendarEvent {
  title: string;
  start: string; // ISO 8601, UTC. All day: just the date
  end: string; // the same. All day: the day after the last
  all_day: boolean;
}
/** What comes with a response from the calendar. */
export interface CalendarContext {
  events: CalendarEvent[]; // on the page they were at
}

/** As much of a list as fits on the glasses. */
export interface ListPage {
  text: string; // the lines, as they are shown
  ids: string[]; // the items on it
}
export const TODO_COLS = END_COLS - 2; // next to the dash, and all the same so that the dashes line up
export const TODO_LINES = 4; // for one item
export const TODO_MAX = 60; // characters
export const TODOS_MAX = 30;

export const todoPages = (todos: Todo[]): ListPage[] =>
  todos.length ? listPages(todos.map(({ id, text }) => ({ id, lines: listItem("- ", text) }))) : [{ text: "Nothing to do", ids: [] }];

/** The lines of an item, with those after the first in line with its text. */
export const listItem = (mark: string, text: string, max = Infinity): string[] =>
  fit(text, max, END_COLS - mark.length).map((line, i) => (i ? " ".repeat(mark.length) : mark) + line);

/** A list as pages with as many whole items as fit. Lines are filled up with spaces, because the glasses centre them. */
export function listPages(items: { id: string; lines: string[] }[]): ListPage[] {
  const all = items.reduce((sum, { lines }) => sum + lines.length, 0) <= PAGE_LINES;
  const pages: { lines: string[]; ids: string[] }[] = [];
  for (const { id, lines } of items) {
    let page = pages.at(-1);
    if (!page || (!all && page.lines.length + lines.length >= PAGE_LINES)) pages.push((page = { lines: [], ids: [] })); // the last line is for 1/3
    page.lines.push(...lines);
    page.ids.push(id);
  }
  return pages.map(({ lines, ids }, i) => {
    const width = Math.max(...lines.map((line) => line.length));
    return { text: [...lines.map((line) => line.padEnd(width)), ...(all ? [] : [`${i + 1}/${pages.length}`])].join("\n"), ids };
  });
}

/** Said first, it sends the rest to the agents. A placeholder until the real one is chosen. */
export const WAKE_WORD = "helm";

/** What follows the wake word, or null if the text doesn't begin with it. */
export function afterWakeWord(text: string): string | null {
  const [, first = "", rest = ""] = /^[^\p{L}\p{N}]*([\p{L}\p{N}'-]+)[\s\p{P}]*([^]*)$/u.exec(text.trim()) ?? [];
  return first.toLowerCase() === WAKE_WORD && rest ? rest : null;
}

/** The words that open a module. */
const COMMANDS = { todo: "todo", calendar: "today" } as const;
const commands = (on: Features) => Object.entries(COMMANDS).flatMap(([module, word]) => (on[module as Feature] ? [`"${word}"`] : []));
/** Whether anything listens to the wearer. */
export const canTalk = (on: Features): boolean => on.agents || commands(on).length > 0;
/** What the wearer could have said, naming only what is on. */
export function sayHint(on: Features): string {
  const words = commands(on).join(" or ");
  return on.agents ? `Say "${WAKE_WORD}" first${words && `, or ${words}`}` : `Say ${words}`;
}

/** Helm's own agent, and what it has used. Counts are as DeepSeek reports them. */
export interface Helper {
  ready: boolean; // the server has a key for it
  on: boolean;
  limit: number; // tokens a day (UTC); after that it stops until the next
  today: { calls: number; tokens: number };
  month: { calls: number; input: number; cached: number; output: number }; // `input` includes `cached`
  balance: string | null; // such as "4.98 USD"; null = DeepSeek didn't say
}
export const HELPER_TOKENS_A_DAY = 50_000;

/** One line in the captain's log. The server writes it and never changes it. */
export interface LogEntry {
  id: string;
  at: string; // ISO 8601, UTC
  what:
    | "arrived" // a card or question came in; note = the gate's reason at that moment
    | "repeated" // the same card came again
    | "shown" // it lit up the glasses
    | "looked" // button pressed while dark; card = what it brought up
    | "answered" // note = the choice
    | "later" // put off on the glasses
    | "timeout" // went dark unanswered on the glasses
    | "said" // the wearer spoke to whoever is behind the card, or to the agents; note = the words
    | "command" // they opened a module, such as todo; note = the words
    | "unheard" // they said something that is no command, or is switched off; note = the words
    | "todo" // the list changed; note = "added: ..." or "done: ..."
    | "dismissed"
    | "expired"
    | "photo" // note = what the wearer wrote with it
    | "gate" // the gate's settings were changed
    | "info-bar" // the info bar's settings were changed
    | "feature" // one was switched; note = its name and "on" or "off"
    | "backup" // the regular copy of the database failed
    | "on" // the server started
    | "off"; // the server stopped; note = why, if it did so by itself
  note: string | null;
  drill: boolean; // simulated from the web app
  card: Card | null; // as it is now; its body only when it arrived
  photo_id: string | null; // null once the photo is gone
}

/** A photo for the agents: a JPEG no larger than the ones the glasses' camera takes. */
export interface Photo {
  id: string;
  note: string | null;
  created_at: string;
  image: string; // base64
}
export const PHOTO_WIDTH = 640;
export const PHOTO_HEIGHT = 480;
export const PHOTO_MAX_BYTES = 150_000;
export const PHOTOS_KEPT = 20; // older ones are deleted

/** What /api/power on the web app's own address answers. "on" means the server answers too. */
export type PowerState = "on" | "off" | "starting" | "stopping";
export interface Power {
  state: PowerState;
  server: string; // origin of the server it switches
}

/** What /api/login on the web app's own address answers to the right email and password. */
export interface Login {
  token: string; // the server's API token
  server: string; // its origin
}

/** What /api/billing on the web app's own address answers. null = the provider doesn't say. */
export interface Billing {
  checked_at: string;
  bills: Bill[];
}
export interface Bill {
  name: string;
  status: "ok" | "not set up" | "failed";
  problem: string | null;
  plan: string | null;
  period: { start: string; end: string } | null;
  project_cents: number | null; // this project, before credits
  account_due_cents: number | null; // the whole account, after credits
  credit: { left_cents: number; of_cents: number } | null; // the whole account
  usage: Usage[]; // this project
  link: string | null;
}
export interface Usage {
  name: string;
  amount: number | null;
  unit: string | null;
  limit: number | null;
  cents: number | null;
}

/** Turn any text into the printable ASCII the glasses' font has. */
export function toAscii(input: string): string {
  return input
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(/[^\x20-\x7e\n]/gu, "?");
}

/** Characters that fit on a line of a card, counting from 0. Right for one page of 10 lines as well as for
 *  pages of 9 and their number: the tenth is the last of one, or the first of the next. */
const room = (line: number) => (line % (PAGE_LINES - 1) ? COLS : END_COLS);

/** Wrap to `width`, or to the display. A newline always starts a new line. Longer words are cut. */
export function wrap(text: string, width?: number): string[] {
  const lines: string[] = [];
  const max = () => width ?? room(lines.length);
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ").filter(Boolean)) {
      if (line === "") line = word;
      else if (line.length + 1 + word.length <= max()) line += " " + word;
      else {
        lines.push(line);
        line = word;
      }
      while (line.length > max()) {
        const rest = line.slice(max());
        lines.push(line.slice(0, max()));
        line = rest;
      }
    }
    if (line !== "") lines.push(line);
  }
  return lines;
}

/** Wrap and cut to max lines, ending in ".." when something was cut. */
export function fit(text: string, max: number, width?: number): string[] {
  const lines = wrap(text, width);
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = kept[max - 1].slice(0, (width ?? room(max - 1)) - 2) + "..";
  return kept;
}

/** Pictograms in the info bar. In a line each is one character. */
export const ICON = { battery: "\x01", mail: "\x08", noPhone: "\x0c" };
/** All the bar can write: 7 rows of 8 dots each. Strokes are one dot wide and the 0 is empty, because
 *  every lit dot costs charge. device/main.lua holds the same dots. */
export const SMALL: Record<string, string> = {
  "0": "3C42424242423C", "1": "10301010101038", "2": "3C42020C30407E", "3": "3C42021C02423C", "4": "040C14247E0404",
  "5": "7E407C0202423C", "6": "1C20407C42423C", "7": "7E020408081010", "8": "3C42423C42423C", "9": "3C42423E020438",
  ":": "00181800181800", "+": "0010107C101000", "-": "0000003C000000",
  " ": "00000000000000",
  [ICON.battery]: "183C242424243C",
  [ICON.mail]: "FEC6AA928282FE",
  [ICON.noPhone]: "F09592959090F0",
};

/** The microphone, among the letters of a card. Agents can't send it: it is not ASCII they can write. */
export const MIC = "\x7f";

/** The info bar in words, for those who can't see the pictures. */
export function inWords(bar: string[]): string {
  const say = (part: string) => {
    const [sign, rest] = [part[0], part.slice(1)];
    if (sign === ICON.battery) return `battery ${rest}%`;
    if (sign === ICON.mail) return `${rest} waiting`;
    return sign === ICON.noPhone ? "no phone" : part;
  };
  return bar.flatMap((row) => row.split("  ")).filter(Boolean).map(say).join(", ");
}

/** What the info bar says: the time at the very top, and in one row below it the battery and how many
 *  questions and cards wait. Nothing waiting shows nothing, unless the bar would be empty.
 *  device/main.lua writes the same. */
export function barParts({ show, utc, offset_min, questions, cards, battery }: InfoBarData): string[] {
  const at = new Date((utc + offset_min * 60) * 1000);
  const hour = show.hours24 ? String(at.getUTCHours()).padStart(2, "0") : String(at.getUTCHours() % 12 || 12);
  const time = show.time ? `${hour}:${String(at.getUTCMinutes()).padStart(2, "0")}` : "";
  const row = show.battery && battery !== null ? [ICON.battery + battery] : [];
  const n = questions + cards;
  if (show.waiting && (n > 0 || !(time || row.length))) row.push(ICON.mail + (n > 9 ? "9+" : n));
  return [time, row.join("  ")];
}

/** Minutes to add to UTC in this time zone at this moment, summer time included. */
export function offsetMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(at);
  const name = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  const [, sign, hours, minutes] = /([+-])(\d\d):(\d\d)/.exec(name) ?? [];
  return sign ? (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : 0;
}
