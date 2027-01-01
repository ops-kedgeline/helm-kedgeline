// What the wearer chose and said, kept until whoever it is for collects it. Each is given out once.
import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import type { Card, Response } from "../../shared/contract.ts";
import { type CardRow, toCard } from "./cards.ts";
import type { Turn, Turns } from "./turns.ts";

interface NewResponse {
  option: string | null;
  text: string | null;
  card: Card | null;
  context: unknown;
  source: string | null; // the agent it is for; null = the first to ask
}
type Row = Pick<Response, "id" | "option" | "text" | "context"> & { card_id: string | null; created_at: Date };

export class Responses {
  #turns: Turns;

  constructor(turns: Turns) {
    this.#turns = turns;
  }

  async add({ sql, now }: Turn, { option, text, card, context, source }: NewResponse): Promise<void> {
    await sql.query("insert into responses (id, option, text, card_id, context, source, created_at) values ($1, $2, $3, $4, $5, $6, $7)", [
      randomUUID(), option, text, card?.id ?? null, context == null ? null : JSON.stringify(context), source, now.toISOString(),
    ]);
  }

  /** The oldest one for this agent, or null if none came in time. */
  async next(source: string, waitMs: number, client: AbortSignal): Promise<Response | null> {
    const { changes } = this.#turns;
    const deadline = performance.now() + waitMs;
    while (true) {
      const seen = changes.count;
      const response = await this.#turns.locked(async (turn) => {
        if (!turn.on.agents) throw new HTTPException(403, { message: "Agents are switched off in Helm." });
        if (client.aborted) return null; // it would be lost
        return this.#take(turn, source);
      });
      const left = deadline - performance.now();
      if (response || left <= 0 || client.aborted) return response;
      await changes.after(seen, left, client);
    }
  }

  /** An agent that looked up the answer itself needs no second notice. */
  async collected({ sql, now }: Turn, cardId: string): Promise<void> {
    await sql.query("update responses set read_at = $1 where card_id = $2 and option is not null and read_at is null", [now.toISOString(), cardId]);
  }

  async #take({ sql, now }: Turn, source: string): Promise<Response | null> {
    const { rows } = await sql.query<Row>(
      `update responses set read_at = $1 where seq = (select min(seq) from responses where read_at is null and (source = $2 or source is null)) returning *`,
      [now.toISOString(), source],
    );
    if (!rows[0]) return null;
    const { id, created_at, option, text, context, card_id } = rows[0];
    const found = card_id ? await sql.query<CardRow>("select * from cards where id = $1", [card_id]) : null;
    const card = found?.rows[0] ? toCard(found.rows[0]) : null;
    return {
      id, created_at: created_at.toISOString(), option, text,
      card: card && { id: card.id, module: card.module, source: card.source, text: card.text, body: card.body },
      context,
    };
  }
}
