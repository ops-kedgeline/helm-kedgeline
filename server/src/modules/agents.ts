// Outside agents, such as Claude. Each gets the responses to its own cards, and nobody else's.
import { afterWakeWord } from "../../../shared/contract.ts";
import type { Turn } from "../turns.ts";
import type { Responses } from "../responses.ts";
import type { Module, Reaction } from "./module.ts";

export class AgentsModule implements Module {
  readonly id = "agents";
  #responses: Responses;

  constructor(responses: Responses) {
    this.#responses = responses;
  }

  async ask(turn: Turn, text: string): Promise<void> {
    await this.#responses.add(turn, { option: null, text: afterWakeWord(text) ?? text, card: null, context: null, source: null });
  }

  async respond(turn: Turn, { card, option, text }: Reaction): Promise<false | void> {
    if (text !== null && !turn.on.agents) return false;
    await this.#responses.add(turn, { option, text, card, context: card.context, source: card.source });
  }
}
