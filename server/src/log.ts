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
  photo?: string;
  note?: string | null;
  drill?: boolean;
}
interface LogRow {
  id: string;
  at: Date;
  what: LogEntry["what"];
  card_id: string | null;
  photo_id: string | null;
  note: string | null;
  drill: boolean;
}

export async function writeLog(sql: Sql, at: Date, { what, card, photo, note, drill }: NewEntry): Promise<void> {
  await sql.query("insert into log (at, what, card_id, photo_id, note, drill) values ($1, $2, $3, $4, $5, $6)", [
    at.toISOString(), what, card?.id ?? null, photo ?? null, note ?? null, drill ?? false,
  ]);
}

/** Newest first, with each card as it is now. A photo that is gone has no `photo_id`. */
export function readLog(turns: Turns, { limit, before }: z.output<typeof LogQuery>): Promise<LogEntry[]> {
  return turns.locked(async ({ sql }) => {
    const { rows: entries } = await sql.query<LogRow>(
      `select cast(log.seq as text) as id, at, what, card_id, photos.id as photo_id, log.note, drill
        from log left join photos on photos.id = photo_id
        where $1 is null or (at, log.seq) < (select at, seq from log where seq = $1)
        order by at desc, log.seq desc limit $2`,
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
