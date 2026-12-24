// The contract every part shares.
// Plain erasable TypeScript: runs in Node 24 without a build step.

export const COLS = 13; // characters per line
export const CARD_LINES = 4; // lines on a card
export const ASK_LINES = 3; // lines for a question; line 4 shows the option
export const OPTION_MAX = 11; // "> " + option fits in 13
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

export type DeviceEvent = { event_id: string } & (
  | { type: "delivered"; card_id: string; battery?: number }
  | { type: "timeout"; card_id: string } // an ask went dark unanswered
  | { type: "later"; card_id: string } // double press on an ask
  | { type: "answer"; card_id: string; option: number }
  | { type: "status"; battery: number }
);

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
  | { kind: "card"; card: Card } // an open ask comes first
  | { kind: "digest"; text: string; card_ids: string[] }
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
