// The captain's log: what happened and when. Lines are added and never changed.
import type { Card, LogEntry } from "../../shared/contract.ts";
import type { Sql } from "./db.ts";

interface NewEntry {
  what: LogEntry["what"];
  card?: Pick<Card, "id">;
  photo?: string;
  note?: string | null;
  drill?: boolean;
}
export interface LogRow {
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

/** Newest first. A photo that is gone has no `photo_id`. */
export async function readLog(sql: Sql, limit: number, before: string | null): Promise<LogRow[]> {
  const { rows } = await sql.query<LogRow>(
    `select log.seq::text as id, at, what, card_id, photos.id as photo_id, log.note, drill
      from log left join photos on photos.id = photo_id
      where $1::bigint is null or (at, log.seq) < (select at, seq from log where seq = $1::bigint)
      order by at desc, log.seq desc limit $2`,
    [before, limit],
  );
  return rows;
}
