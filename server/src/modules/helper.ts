// Helm's own agent as a module. What it does with a message is in ../helper.ts.
import { type Helper, HELPER_TOKENS_A_DAY, type Response } from "../../../shared/contract.ts";
import type { HelperAgent, HelperStore, createHelper } from "../helper.ts";
import { NewCard, TodoChange, check, storable } from "../input.ts";
import type { Responses } from "../responses.ts";
import type { Screen } from "../screen.ts";
import type { Turn, Turns } from "../turns.ts";
import type { Module, Reaction } from "./module.ts";
import type { TodoModule } from "./todo.ts";

const FRESH_MS = 10 * 60_000;

export class HelperModule implements Module {
  readonly id = "helper";
  #turns: Turns;
  #responses: Responses;
  #agent: HelperAgent | undefined;

  constructor(options: { turns: Turns; responses: Responses; screen: Screen; todo: TodoModule; key?: string; makeHelper: typeof createHelper }) {
    const { turns, responses, screen, todo, key, makeHelper } = options;
    this.#turns = turns;
    this.#responses = responses;
    const store: HelperStore = {
      claim: () => this.#claim(),
      used: () => this.#used(),
      addUsage: (usage) => this.#addUsage(usage),
      say: (text) => screen.publish("helper", check(NewCard, { text: storable(text), source: "Helm", urgency: "high" }, 422)),
      todos: (change) => todo.todos(check(TodoChange, change, 422)),
      todosOn: async () => turns.locked(async ({ on }) => on.todo),
    };
    this.#agent = key ? makeHelper({ key, store }) : undefined;
  }

  /** There may be something for it. */
  wake(): void {
    this.#agent?.wake();
  }

  /** The conversation goes on. */
  async respond(turn: Turn, { card, option, text }: Reaction): Promise<false | void> {
    if (!turn.on.agents) return false;
    await this.#responses.add(turn, { option, text, card, context: card.context, source: null });
  }

  async status(): Promise<Helper> {
    const on = await this.#turns.locked(async (turn) => turn.on.helper);
    const balance = this.#agent && on ? await this.#agent.balance() : null; // off = nothing is sent to DeepSeek
    return { ready: Boolean(this.#agent), on, limit: HELPER_TOKENS_A_DAY, ...(await this.#used()), balance };
  }

  #claim(): Promise<Response | null> {
    return this.#turns.locked(async (turn) =>
      turn.on.agents && turn.on.helper ? this.#responses.forHelper(turn, new Date(turn.now.getTime() - FRESH_MS)) : null,
    );
  }

  /** What it used today and this month, in UTC. */
  async #used(): Promise<Pick<Helper, "today" | "month">> {
    const today = this.#turns.clock().toISOString().slice(0, 10);
    const { rows } = await this.#turns.db.query<Helper["month"] & { today: number; tokens: number }>(
      `select coalesce(sum(calls), 0)::int as calls, coalesce(sum(input), 0)::int as input,
        coalesce(sum(cached), 0)::int as cached, coalesce(sum(output), 0)::int as output,
        coalesce(sum(calls) filter (where day = $1), 0)::int as today,
        coalesce(sum(input + output) filter (where day = $1), 0)::int as tokens
       from usage where day between $2 and $1`,
      [today, `${today.slice(0, 7)}-01`],
    );
    const { today: calls, tokens, ...month } = rows[0];
    return { today: { calls, tokens }, month };
  }

  /** One call. */
  async #addUsage({ input, cached, output }: { input: number; cached: number; output: number }): Promise<void> {
    await this.#turns.db.query(
      `insert into usage (day, calls, input, cached, output) values ($1, 1, $2, $3, $4)
       on conflict (day) do update set calls = usage.calls + 1, input = usage.input + excluded.input,
        cached = usage.cached + excluded.cached, output = usage.output + excluded.output`,
      [this.#turns.clock().toISOString().slice(0, 10), input, cached, output],
    );
  }
}
