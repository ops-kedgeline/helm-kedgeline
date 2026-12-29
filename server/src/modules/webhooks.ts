// Webhooks: any service that can call an address can send a card.
import { randomBytes, randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import type { Card } from "../../../shared/contract.ts";
import { sameHash, sha256 } from "../auth.ts";
import type { NewHook } from "../input.ts";
import type { Responses } from "../responses.ts";
import type { Screen } from "../screen.ts";
import { hookText } from "../text.ts";
import type { Turn, Turns } from "../turns.ts";
import type { Module, Reaction } from "./module.ts";

interface Hook {
  id: string;
  name: string;
  template: string | null;
  secret_hash: string;
  created_at: Date;
  last_used_at: Date | null;
}
type PublicHook = Omit<Hook, "secret_hash">;

export class WebhooksModule implements Module {
  readonly id = "webhooks";
  #turns: Turns;
  #responses: Responses;
  #screen: Screen;

  constructor(turns: Turns, responses: Responses, screen: Screen) {
    this.#turns = turns;
    this.#responses = responses;
    this.#screen = screen;
  }

  /** Nobody listens behind a webhook, so what the wearer says about its card goes to an agent. */
  async respond(turn: Turn, { card, option, text }: Reaction): Promise<false | void> {
    if (!turn.on.agents) return false;
    await this.#responses.add(turn, { option, text, card, context: card.context, source: null });
  }

  /** Makes a card of a request. `drill`: from the web app. */
  receive(hook: Hook, payload: unknown, drill = false): Promise<Card> {
    return this.#turns.changing(async (turn) => {
      if (!turn.on.webhooks) throw new HTTPException(403, { message: "Webhooks are switched off in Helm." });
      await turn.sql.query("update hooks set last_used_at = $2 where id = $1", [hook.id, turn.now.toISOString()]);
      return (await this.#screen.put(turn, "webhooks", { text: hookText(hook, payload), source: hook.name }, drill)).card;
    });
  }

  async list(): Promise<PublicHook[]> {
    const { rows } = await this.#turns.db.query<PublicHook>("select id, name, template, created_at, last_used_at from hooks order by created_at desc, id");
    return rows;
  }

  async create({ name, template }: z.output<typeof NewHook>): Promise<PublicHook & { path: string }> {
    const id = randomUUID();
    const secret = randomBytes(32).toString("base64url");
    const { rows } = await this.#turns.db.query<PublicHook>(
      `insert into hooks (id, name, template, secret_hash, created_at) values ($1, $2, $3, $4, $5)
       returning id, name, template, created_at, last_used_at`,
      [id, name, template ?? null, sha256(secret), this.#turns.clock().toISOString()],
    );
    return { ...rows[0], path: `/hooks/${id}/${secret}` };
  }

  async delete(id: string): Promise<void> {
    const { rows } = await this.#turns.db.query("delete from hooks where id = $1 returning id", [id]);
    if (!rows[0]) throw new HTTPException(404, { message: "There is no such webhook." });
  }

  /** `secret` is null only for a drill, which the API token allows. */
  async find(id: string, secret: string | null): Promise<Hook> {
    const { rows } = await this.#turns.db.query<Hook>("select * from hooks where id = $1", [id]);
    if (!rows[0] || (secret !== null && !sameHash(sha256(secret), rows[0].secret_hash))) {
      throw new HTTPException(404, { message: "There is no such webhook." });
    }
    return rows[0];
  }
}
