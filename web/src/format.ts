import { type Card, type Feature, type Input, type LogEntry, isQuestion } from "../../shared/contract.ts";

/** "just now", "4 min", "3 h", "2 days" */
export function span(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}

export function ago(iso: string, now: number): string {
  const ms = now - Date.parse(iso);
  return ms < 60_000 ? "just now" : `${span(ms)} ago`;
}

export function expiry(iso: string | null, now: number): string {
  if (!iso) return "does not expire";
  const ms = Date.parse(iso) - now;
  return ms <= 0 ? "expiring now" : `expires in ${span(ms)}`;
}

export function fullTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

export function isOpen(card: Card): boolean {
  return card.status === "queued" || card.status === "held" || (isQuestion(card) && card.status === "delivered");
}

const LABELS: Record<Card["status"], string> = {
  queued: "On its way",
  held: "Held",
  delivered: "Shown",
  answered: "Answered",
  dismissed: "Dismissed",
  expired: "Expired",
  dropped: "Dropped",
};

export function statusLabel(card: Card): string {
  return LABELS[card.status];
}

/** The gate's reason without a first word that the status already says. */
export function gateReason(card: Card): string {
  const [word, ...rest] = card.gate_reason.split(": ");
  const said = word === "now" || word === card.status;
  return said && rest.length ? rest.join(": ") : card.gate_reason;
}

/** How a closed question ended, in a sentence. */
export function outcome(card: Card): string {
  if (card.status === "answered") {
    const choice = card.options[card.answer ?? -1] ?? "unknown";
    return card.answered_via === "glasses" ? `Answered on the glasses: ${choice}` : `You answered: ${choice}`;
  }
  if (card.status === "expired") return "Expired without an answer";
  if (card.status === "dismissed") return "Dismissed without an answer";
  return statusLabel(card);
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

/** A line of the log: words, then what was said, then a remark in the margin. */
export const FEATURE_NAMES: Record<Feature, string> = { agents: "Agents", webhooks: "Webhooks", todo: "To-do list", calendar: "Calendar", search: "Web search", helper: "Helm's own agent", taps: "Taps on the frame", remote: "Watch remote" };

export const INPUT_NAMES: Record<Input, string> = { press: "Press", hold: "Hold", double_press: "Press twice", tap: "Tap", double_tap: "Tap twice", triple_tap: "Tap three times" };

export interface Line {
  words: string;
  said: string | null;
  remark: string | null;
}

export function logLine({ what, card, note }: LogEntry): Line {
  const said = card?.text ?? null;
  const from = card?.source ?? "Someone";
  const line = (words: string, remark: string | null = null): Line => ({ words, said, remark });
  switch (what) {
    case "arrived":
      return line(`${from} ${card && isQuestion(card) ? "asked" : "sent"}`, arrival(note));
    case "repeated":
      return line(`${from} sent again`);
    case "shown":
      return line("Shown on the glasses");
    case "looked":
      if (card) return line(isQuestion(card) ? "You looked, and saw the question" : "You looked, and saw");
      return { words: note ? "You looked, and saw" : "You looked. Nothing was waiting.", said: note && note.replaceAll("\n", " / "), remark: null };
    case "answered":
      return line(`You answered “${note}” to`, card && (card.answered_via === "glasses" ? "On the glasses" : "In the web app"));
    case "later":
      return line("You put off");
    case "timeout":
      return line("No answer on the glasses to", "It waits until you look again");
    case "said":
      return card ? line(`You said “${note}” about`) : { words: "You said", said: note, remark: null };
    case "command":
      return { words: "You opened", said: note, remark: null };
    case "searched":
      return { words: "You asked the web", said: note, remark: null };
    case "unheard":
      return { words: "You said", said: note, remark: "Not a command, or switched off" };
    case "todo": {
      const [, done, item] = /^(?:added|(done)): (.*)$/s.exec(note ?? "") ?? [];
      return { words: done ? "Done, and off the to-do list" : "Added to the to-do list", said: item ?? note, remark: null };
    }
    case "dismissed":
      return line("You dismissed");
    case "expired":
      return line(card && isQuestion(card) ? "Expired without an answer" : "Expired");
    case "photo":
      return { words: note ? "You sent a photo and wrote" : "You sent a photo.", said: note, remark: null };
    case "gate":
      return { words: "You changed what may light up.", said: null, remark: null };
    case "info-bar":
      return { words: "You changed how the glasses work.", said: null, remark: null };
    case "feature": {
      const [feature, state] = (note ?? "").split(" ");
      return { words: `You switched ${FEATURE_NAMES[feature as Feature] ?? feature} ${state}.`, said: null, remark: null };
    }
    case "backup":
      return { words: "The backup copy could not be made.", said: null, remark: "It is tried again every hour" };
    case "on":
      return { words: "The server came on.", said: null, remark: null };
    case "off":
      return { words: "The server went off.", said: null, remark: note && capital(note) };
  }
}

/** What the gate did with a card, from a reason such as "held: quiet hours". */
function arrival(note: string | null): string | null {
  const [, word, why] = /^(now|held|dropped): (.*)$/s.exec(note ?? "") ?? [];
  if (!word) return note;
  if (word === "now") return why === "a question" ? "Sent to the glasses" : `Sent to the glasses: ${why}`;
  return `${capital(word)}: ${why}`;
}

const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
