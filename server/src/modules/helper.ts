// Helm's own agent as a module. What it does with a message is in ../helper.ts.
import { type Helper, HELPER_TOKENS_A_DAY, type Response } from "../../../shared/contract.ts";
import type { HelperAgent, HelperStore, createHelper } from "../helper.ts";
import { NewCard, TodoChange, check, storable } from "../input.ts";
import type { Responses } from "../responses.ts";
import type { Screen } from "../screen.ts";
import type { Turn, Turns } from "../turns.ts";
import type { Usage } from "../usage.ts";
import type { Module, Reaction } from "./module.ts";
import type { TodoModule } from "./todo.ts";

const FRESH_MS = 10 * 60_000;

export class HelperModule implements Module {
  readonly id = "helper";
  #turns: Turns;
  #responses: Responses;
  #usage: Usage;
  #agent: HelperAgent | undefined;

  constructor(options: { turns: Turns; responses: Responses; screen: Screen; todo: TodoModule; usage: Usage; key?: string; makeHelper: typeof createHelper }) {
    const { turns, responses, screen, todo, usage, key, makeHelper } = options;
    this.#turns = turns;
    this.#responses = responses;
    this.#usage = usage;
    const store: HelperStore = {
      claim: () => this.#claim(),
      used: () => usage.used(),
      addUsage: (tokens) => usage.add(tokens),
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
    const on = await this.#turns.locked(async (turn) => turn.on.helper || turn.on.search);
    const balance = this.#agent && on ? await this.#agent.balance() : null; // off = nothing is sent to DeepSeek
    return { ready: Boolean(this.#agent), on, limit: HELPER_TOKENS_A_DAY, ...(await this.#usage.used()), balance };
  }

  #claim(): Promise<Response | null> {
    return this.#turns.locked(async (turn) =>
      turn.on.agents && turn.on.helper ? this.#responses.forHelper(turn, new Date(turn.now.getTime() - FRESH_MS)) : null,
    );
  }
}
