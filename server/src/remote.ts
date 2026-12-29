// Presses that come from a remote, such as a watch, on their way to the practice glasses.
import { HTTPException } from "hono/http-exception";
import type { RemotePress } from "../../shared/contract.ts";
import { Changes } from "./changes.ts";
import type { Turns } from "./turns.ts";

const KEEP_MS = 5_000; // an older press is forgotten: nothing should light up out of the blue

/** In memory only: a press is worth nothing a moment later. */
export class Remote {
  #turns: Turns;
  #changes = new Changes();
  #presses: RemotePress[] = [];
  #last = 0;
  #asked = -Infinity; // when the practice glasses last asked

  constructor(turns: Turns) {
    this.#turns = turns;
  }

  async press(press: Omit<RemotePress, "id">): Promise<void> {
    if (!(await this.#turns.locked(async ({ on }) => on.remote))) throw new HTTPException(403, { message: "The watch remote is switched off in Helm." });
    const now = this.#turns.clock().getTime();
    if (!this.#changes.waiting && now - this.#asked > KEEP_MS) {
      throw new HTTPException(409, { message: "No glasses are listening. Put on the practice glasses in the Simulator, and keep that page in view." });
    }
    // From the clock, so that numbers go on rising after a restart
    this.#last = Math.max(this.#last + 1, now);
    this.#presses = [...this.#fresh(0), { id: this.#last, ...press }];
    this.#changes.announce();
  }

  /** The first press after this one. Waits if there is none yet. One at a time: the next is for what this one brings up. */
  async next(after: number, ms: number, client: AbortSignal): Promise<RemotePress | null> {
    const seen = this.#changes.count;
    if (!this.#fresh(after).length) await this.#changes.after(seen, ms, client);
    if (!client.aborted) this.#asked = this.#turns.clock().getTime();
    return this.#fresh(after)[0] ?? null;
  }

  #fresh(after: number): RemotePress[] {
    const since = this.#turns.clock().getTime() - KEEP_MS;
    return this.#presses.filter(({ id }) => id > after && id >= since);
  }
}
