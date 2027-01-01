// Cards as they are in the database.
import { HTTPException } from "hono/http-exception";
import type { Card, Status } from "../../shared/contract.ts";
import type { Sql } from "./db.ts";

export type CardRow = Omit<Card, "created_at" | "delivered_at" | "answered_at" | "expires_at"> & {
  created_at: Date;
  delivered_at: Date | null;
  answered_at: Date | null;
  expires_at: Date | null;
};

/** For `where`: a question that is out, or anything that still waits. */
export const QUESTION = "options <> '[]'";
/** What Next on the glasses goes through: questions first, oldest first, then cards, high urgency first, then newest. */
export const WAITS = `(status = 'held' or (${QUESTION} and status = 'delivered'))`;
export const IN_TURN = `${QUESTION} desc, case when ${QUESTION} then seq end, urgency = 'high' desc, seq desc`;
export const isOpen = (card: { options: string[]; status: Status }) =>
  card.status === "queued" || card.status === "held" || (card.options.length > 0 && card.status === "delivered");

export async function findCard(sql: Sql, id: string): Promise<Card> {
  const { rows } = await sql.query<CardRow>("select * from cards where id = $1", [id]);
  if (!rows[0]) throw new HTTPException(404, { message: "There is no such card." });
  return toCard(rows[0]);
}

export function toCard(row: CardRow): Card {
  const iso = (date: Date | null) => date?.toISOString() ?? null;
  return {
    id: row.id,
    module: row.module,
    source: row.source,
    text: row.text,
    pages: row.pages,
    body: row.body,
    options: row.options,
    confirm: row.confirm,
    context: row.context,
    urgency: row.urgency,
    status: row.status,
    gate_reason: row.gate_reason,
    answer: row.answer,
    answered_via: row.answered_via,
    repeats: row.repeats,
    created_at: row.created_at.toISOString(),
    delivered_at: iso(row.delivered_at),
    answered_at: iso(row.answered_at),
    expires_at: iso(row.expires_at),
  };
}
