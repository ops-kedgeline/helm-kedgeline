// The captain's log: what happened and when. Lines are added and never changed.
import type { z } from "zod";
import type { Card, LogEntry } from "../../shared/contract.ts";
import { type CardRow, toCard } from "./cards.ts";
import type { Sql } from "./db.ts";
import type { LogQuery } from "./input.ts";
import type { Turns } from "./turns.ts";

interface NewEntry {
  what: LogEntry["what"];
  card?: Pick<Card, "id">;
  note?: string | null;
}
interface LogRow {
  id: string;
  at: Date;
  what: LogEntry["what"];
  card_id: string | null;
  note: string | null;
}

export async function writeLog(sql: Sql, at: Date, { what, card, note }: NewEntry): Promise<void> {
  await sql.query("insert into log (at, what, card_id, note) values ($1, $2, $3, $4)", [
    at.toISOString(), what, card?.id ?? null, note ?? null,
  ]);
}

/** Newest first, with each card as it is now. */
export function readLog(turns: Turns, { limit, before }: z.output<typeof LogQuery>): Promise<LogEntry[]> {
  return turns.locked(async ({ sql }) => {
    const { rows: entries } = await sql.query<LogRow>(
      `select cast(seq as text) as id, at, what, card_id, note from log
        where $1 is null or (at, seq) < (select at, seq from log where seq = $1)
        order by at desc, seq desc limit $2`,
      [before ?? null, limit],
    );
    const ids = [...new Set(entries.map((entry) => entry.card_id))];
    const { rows } = await sql.query<CardRow>("select * from cards where id in (select value from json_each($1))", [JSON.stringify(ids)]);
    const cards = new Map(rows.map((row) => [row.id, toCard(row)]));
    return entries.map(({ card_id, at, ...entry }) => {
      const card = cards.get(card_id ?? "");
      const body = entry.what === "arrived" && card ? card.body : null;
      return { ...entry, at: at.toISOString(), card: card ? { ...card, body } : null };
    });
  });
}
