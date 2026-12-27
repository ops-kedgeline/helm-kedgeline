// The contract every part shares.
// Plain erasable TypeScript: runs in Node 24 without a build step.

export const COLS = 20; // characters per line
export const CARD_LINES = 4; // lines on a card
export const ASK_LINES = 3; // lines for a question; line 4 shows the option
export const OPTION_MAX = 11; // short, so that it reads at a glance
export const MAX_LIGHT = 0.02; // share of an all-white screen's light

export type Urgency = "low" | "normal" | "high";
export type Kind = "info" | "ask";
export type Status =
  | "queued" // waiting to be sent to the glasses now
  | "held" // waits for the next glance
  | "delivered" // shown on the glasses
  | "answered" // asks only
  | "dismissed" // closed by the user without an answer
  | "expired" // passed expires_at with no answer
  | "dropped"; // the gate threw it away; kept in history

export interface Card {
  id: string;
  kind: Kind;
  text: string; // what the glasses show: ASCII, already fits
  body: string | null; // full text, for the web app only
  source: string; // "github", "deploy-agent", ...
  urgency: Urgency;
  options: string[]; // asks: 2 or 3; info: empty
  confirm: boolean; // asks: needs a second long press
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
export const GATE_DEFAULT: GateSettings = { rules: [], quiet: null, max_now_per_hour: 12 };

/** The watch: what a press on the dark glasses shows first. At least one row is on. */
export interface WatchSettings {
  time: boolean;
  hours24: boolean;
  battery: boolean;
  waiting: boolean; // how many questions and cards wait
  chime: boolean; // the time lights up by itself at every full and half hour
  timezone: string; // IANA name
}
export const WATCH_DEFAULT: WatchSettings = { time: true, hours24: true, battery: true, waiting: true, chime: true, timezone: "UTC" };

/** What can be switched on and off, and how it starts. A new feature gets a line here, and starts off. */
export const FEATURES = { agents: true, talk: true, webhooks: true, gate: true, drills: true, studio: true, billing: true };
export type Feature = keyof typeof FEATURES;
export type Features = Record<Feature, boolean>;

/** What the glasses need to draw the watch by themselves. */
export interface Watch {
  show: WatchSettings;
  utc: number; // seconds since 1970
  offset_min: number; // from UTC to the wearer's time, right now
  questions: number; // open ones a further press can bring up
  cards: number; // held for the next look
  battery: number | null; // as last reported; the glasses use their own reading
  talk: boolean; // holding the button starts a message
}

export type DeviceEvent = { event_id: string } & (
  | { type: "delivered"; card_id: string; battery?: number }
  | { type: "timeout"; card_id: string } // an ask went dark unanswered
  | { type: "later"; card_id: string } // double press on an ask
  | { type: "answer"; card_id: string; option: number }
  | { type: "message"; text: string; card_id?: string } // what the wearer said, to a card or out of the blue
  | { type: "status"; battery: number }
);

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
    | "said" // the wearer spoke to the agents; note = the words, card = what they replied to
    | "dismissed"
    | "expired"
    | "photo" // note = what the wearer wrote with it
    | "gate" // the gate's settings were changed
    | "watch" // the watch's settings were changed
    | "feature" // one was switched; note = its name and "on" or "off"
    | "on" // the server started
    | "off"; // the server stopped; note = why, if it did so by itself
  note: string | null;
  drill: boolean; // simulated from the web app
  card: Card | null; // as it is now; its body only when it arrived
  photo_id: string | null; // null once the photo is gone
}

/** What the wearer said, for the agents. */
export interface Message {
  id: string;
  text: string;
  created_at: string;
  reply_to: { id: string; kind: Kind; text: string; body: string | null; source: string } | null; // null = a new conversation
}
export const MESSAGE_MAX = 500; // characters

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

export type Glance =
  | { kind: "card"; card: Card } // open asks come first
  | { kind: "empty" };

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

/** Wrap to COLS. A newline always starts a new line. Longer words are cut. */
export function wrap(text: string): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ").filter(Boolean)) {
      if (line === "") line = word;
      else if (line.length + 1 + word.length <= COLS) line += " " + word;
      else {
        lines.push(line);
        line = word;
      }
      while (line.length > COLS) {
        lines.push(line.slice(0, COLS));
        line = line.slice(COLS);
      }
    }
    if (line !== "") lines.push(line);
  }
  return lines;
}

/** Wrap and cut to max lines, ending in ".." when something was cut. */
export function fit(text: string, max: number): string[] {
  const lines = wrap(text);
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = kept[max - 1].slice(0, COLS - 2) + "..";
  return kept;
}


/** Pictograms in the top bar: 7 rows of 8 dots. In a line of text each is one character, as wide as a
 *  letter. device/main.lua holds the same dots. */
export const ICON = { battery: "\x01", question: "\x07", card: "\x08", nothing: "\x0b", noPhone: "\x0c" };
export const ICONS: Record<string, string> = {
  [ICON.battery]: "183C24243C3C3C",
  [ICON.question]: "7C82BA827C3020",
  [ICON.card]: "FEC6AA928282FE",
  [ICON.nothing]: "00010284483000",
  [ICON.noPhone]: "F09592959090F0",
};

/** The microphone, among the letters of a card. Agents can't send it: it is not ASCII they can write. */
export const MIC = "\x7f";

/** The top bar in words, for those who can't see the pictures. */
export function inWords(bar: string[]): string {
  const say = (part: string) => {
    const [sign, rest] = [part[0], part.slice(1)];
    if (sign === ICON.battery) return `battery ${rest}%`;
    if (sign === ICON.question) return `${rest} ${rest === "1" ? "question" : "questions"}`;
    if (sign === ICON.card) return `${rest} ${rest === "1" ? "card" : "cards"}`;
    return sign === ICON.nothing ? "nothing waits" : sign === ICON.noPhone ? "no phone" : part;
  };
  return bar.filter(Boolean).map(say).join(", ");
}

/** What the bar says: the time at the very top, and below it, along the round edge, the battery on
 *  the left, questions in the middle and cards on the right. "" = nothing there. device/main.lua
 *  writes the same. */
export function barParts({ show, utc, offset_min, questions, cards, battery }: Watch): string[] {
  const at = new Date((utc + offset_min * 60) * 1000);
  const hour = show.hours24 ? String(at.getUTCHours()).padStart(2, "0") : String(at.getUTCHours() % 12 || 12);
  const count = (icon: string, n: number) => (show.waiting && n > 0 ? icon + (n > 9 ? "9+" : n) : "");
  return [
    show.time ? `${hour}:${String(at.getUTCMinutes()).padStart(2, "0")}` : "",
    show.battery && battery !== null ? ICON.battery + battery : "",
    show.waiting && questions + cards === 0 ? ICON.nothing : count(ICON.question, questions),
    count(ICON.card, cards),
  ];
}

/** Minutes to add to UTC in this time zone at this moment, summer time included. */
export function offsetMinutes(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(at);
  const name = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  const [, sign, hours, minutes] = /([+-])(\d\d):(\d\d)/.exec(name) ?? [];
  return sign ? (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : 0;
}
