import type { Card } from "../../shared/contract.ts";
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

/** Oldest first, as the glasses order them. A question stays in place after it
 *  closes, so nothing moves under your pointer; new ones join at the end. */
export function mergeQuestions(previous: Card[], incoming: Card[]): Card[] {
  const known = new Map(previous.map((card) => [card.id, card]));
  for (const card of incoming) {
    if (known.has(card.id) || isOpen(card)) known.set(card.id, latest(known.get(card.id), card));
  }
  return [...known.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
}
