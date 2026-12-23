import type { Card } from "../../shared/contract.ts";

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
  return card.status === "queued" || card.status === "held" || (card.kind === "ask" && card.status === "delivered");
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
