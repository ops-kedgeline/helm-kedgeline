// Photos for the agents to look at. Only the newest are kept.
import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import { type Photo, PHOTOS_KEPT } from "../../shared/contract.ts";
import type { NewPhoto } from "./input.ts";
import { writeLog } from "./log.ts";
import type { Turns } from "./turns.ts";

export class Photos {
  #turns: Turns;

  constructor(turns: Turns) {
    this.#turns = turns;
  }

  add({ image, note }: z.output<typeof NewPhoto>): Promise<Omit<Photo, "image">> {
    return this.#turns.locked(async ({ sql, now }) => {
      const id = randomUUID();
      await sql.query("insert into photos (id, image, note, created_at) values ($1, $2, $3, $4)", [id, image, note || null, now.toISOString()]);
      await sql.query("delete from photos where seq not in (select seq from photos order by seq desc limit $1)", [PHOTOS_KEPT]);
      await writeLog(sql, now, { what: "photo", photo: id, note: note || null });
      return { id, note: note || null, created_at: now.toISOString() };
    });
  }

  /** `null` = the newest one. */
  async get(id: string | null): Promise<Photo> {
    const { rows } = await this.#turns.db.query<{ id: string; note: string | null; created_at: Date; image: Uint8Array }>(
      "select id, note, created_at, image from photos where $1::text is null or id = $1 order by seq desc limit 1",
      [id],
    );
    if (!rows[0]) throw new HTTPException(404, { message: id ? "There is no such photo." : "There are no photos." });
    const { created_at, image, ...rest } = rows[0];
    return { ...rest, created_at: created_at.toISOString(), image: Buffer.from(image).toString("base64") };
  }

  async delete(id: string): Promise<void> {
    const { rows } = await this.#turns.db.query("delete from photos where id = $1 returning id", [id]);
    if (!rows[0]) throw new HTTPException(404, { message: "There is no such photo." });
  }
}
