import type { Card, LogEntry } from "../../shared/contract.ts";
import { isOpen } from "./format.ts";

/** A card closed here stays closed: a reply that was already on its way when
 *  you answered may still say "open". */
function latest(local: Card | undefined, incoming: Card): Card {
  return local && !isOpen(local) && isOpen(incoming) ? local : incoming;
}

/** Newest first. Keeps older pages already loaded, unless so much has arrived
 *  that there would be a gap between them and the fresh page. */
export function mergeRecent(previous: Card[], page: Card[], pageSize: number): Card[] {
  const local = new Map(previous.map((card) => [card.id, card]));
  const fresh = page.map((card) => latest(local.get(card.id), card));
  if (page.length < pageSize || !page.some((card) => local.has(card.id))) return fresh;
  const inPage = new Set(page.map((card) => card.id));
  const oldest = page[page.length - 1].created_at;
  return [...fresh, ...previous.filter((card) => !inPage.has(card.id) && card.created_at <= oldest)];
}

/** Puts a card into the lines about it. Only the line about its arrival has the full text. */
export function updateLog(log: LogEntry[], card: Card): LogEntry[] {
  return log.map((entry) => (entry.card?.id === card.id ? { ...entry, card: { ...card, body: entry.card.body } } : entry));
}

/** Newest first, like mergeRecent. A line about an expiry may turn up late, between older ones. */
export function mergeLog(previous: LogEntry[], page: LogEntry[], pageSize: number): LogEntry[] {
  const local = new Map(previous.map((entry) => [entry.id, entry]));
  const fresh = page.map((entry) => (entry.card ? { ...entry, card: latest(local.get(entry.id)?.card ?? undefined, entry.card) } : entry));
  if (page.length < pageSize || !page.some((entry) => local.has(entry.id))) return fresh;
  const all = new Map([...previous, ...fresh].map((entry) => [entry.id, entry]));
  return [...all.values()].sort((a, b) => b.at.localeCompare(a.at) || Number(b.id) - Number(a.id));
}

/** Oldest first, as the glasses order them. A question stays in place after it
 *  closes, so nothing moves under your pointer; new ones join at the end. */
export function mergeQuestions(previous: Card[], incoming: Card[]): Card[] {
  const known = new Map(previous.map((card) => [card.id, card]));
  for (const card of incoming) {
    if (known.has(card.id) || isOpen(card)) known.set(card.id, latest(known.get(card.id), card));
  }
  return [...known.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
}
