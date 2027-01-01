// The web search as a module. It takes a question, and publishes the answer as a card. A reply to that, or another
// question soon after, may be about it.
import { type SearchContext, TOKENS_A_DAY, offsetMinutes } from "../../../shared/contract.ts";
import { nameOf, whyOf } from "../deepseek.ts";
import type { Screen } from "../screen.ts";
import type { Found, Search } from "../search.ts";
import { type Turn, timeStyle } from "../turns.ts";
import type { Usage } from "../usage.ts";
import type { Module, Reaction } from "./module.ts";

const KEPT_MAX = 500; // characters of a question or an answer, kept for the next one
const SOON_MS = 5 * 60_000;

export class SearchModule implements Module {
  readonly id = "search";
  readonly takesAnything = true;
  #screen: Screen;
  #usage: Usage;
  #search: Search | undefined;
  #last?: { context: SearchContext; at: number };
  #busy = Promise.resolve(); // one after the other, so that the limit holds

  constructor({ screen, usage, search }: { screen: Screen; usage: Usage; search?: Search }) {
    this.#screen = screen;
    this.#usage = usage;
    this.#search = search;
  }

  async ask(turn: Turn, asked: string): Promise<void> {
    this.#start(turn, asked);
  }

  async respond(turn: Turn, { card, text }: Reaction): Promise<false | void> {
    if (!turn.on.search) return false;
    if (text) this.#start(turn, text, (card.context as SearchContext | null) ?? undefined);
  }

  /** Not awaited: everything else would wait for the web. */
  #start({ now, state }: Turn, asked: string, before?: SearchContext): void {
    const here = new Date(now.getTime() + offsetMinutes(timeStyle(state).timezone, now) * 60_000);
    const time = `${here.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })} ${here.toISOString().slice(0, 16).replace("T", " ")}`;
    this.#busy = this.#busy.then(() => this.#answer(asked, { at: now.getTime(), time }, before)).catch((error) => console.error(`Web search could not show a card: ${nameOf(error)}`));
  }

  async #answer(words: string, { at, time }: { at: number; time: string }, replyTo?: SearchContext): Promise<void> {
    const before = replyTo ?? (this.#last && at - this.#last.at < SOON_MS ? this.#last.context : undefined);
    const { asked, text, sources } = await this.#find(words, time, before).catch((error: unknown): Found => {
      const why = whyOf(error);
      console.error(`Web search failed: ${why || nameOf(error)}`);
      return { asked: words, text: `The web search failed${why && `: ${why}`}`, sources: [] };
    });
    const context: SearchContext = { asked: asked.slice(0, KEPT_MAX), answered: text.slice(0, KEPT_MAX) };
    if (sources.length) this.#last = { context, at };
    await this.#screen.publish("search", { source: "Web search", text, body: [words, ...sources].join("\n"), context, urgency: "high", asked_for: true });
  }

  async #find(asked: string, now: string, before?: SearchContext): Promise<Found> {
    if ((await this.#usage.used()).today.tokens >= TOKENS_A_DAY) return { asked, text: "The web search is done for today", sources: [] };
    return this.#search!(asked, now, before); // without keys the switch can't be on
  }
}
