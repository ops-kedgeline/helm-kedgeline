// What the screen needs to know of a module, and nothing more. A new one is a class like this,
// a line in MODULES and FEATURES in the contract, and a line in app.ts.
import type { Card, ModuleId, Urgency } from "../../../shared/contract.ts";
import type { Turn } from "../turns.ts";

/** A card before the gate has seen it. */
export interface Draft {
  source: string;
  text: string;
  pages?: string[]; // its own layout, such as a list
  body?: string | null;
  options?: string[];
  confirm?: boolean;
  context?: unknown; // comes back with every response
  urgency?: Urgency;
  ttl_s?: number | null;
  dedupe_key?: string | null;
  idempotency_key?: string | null;
  asked_for?: boolean; // by the wearer, just now: it lights up whatever the gate says, and doesn't count for its limit
}

/** What the wearer did with one of the module's cards: chose an option, or spoke. */
export interface Reaction {
  card: Card;
  page: number; // the one they were at, from 0
  option: string | null;
  text: string | null;
}

export interface Module {
  readonly id: ModuleId;
  /** What the wearer says to open it, with no card on the screen. */
  readonly opensOn?: RegExp;
  /** Fetches from elsewhere what that card needs. Before the turn, because everything else waits during one. Never throws. */
  prepare?(): Promise<void>;
  /** The card for that. */
  open?(turn: Turn): Promise<Draft>;
  /** Takes words that are about no card. */
  ask?(turn: Turn, text: string): Promise<void>;
  /** It gets the words that nobody else takes, while it is on. */
  readonly takesAnything?: boolean;
  /** Takes the wearer's response. A card it returns is shown right away. False = nobody is there to take it. */
  respond(turn: Turn, reaction: Reaction): Promise<Draft | false | void>;
}
