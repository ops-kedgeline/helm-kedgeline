// How many of DeepSeek's tokens went to the web search and the to-do list, a row a day (UTC).
import type { DeepSeekUse } from "../../shared/contract.ts";
import type { Turns } from "./turns.ts";

export interface Tokens {
  input: number;
  cached: number; // of the input
  output: number;
}

export class Usage {
  #turns: Turns;

  constructor(turns: Turns) {
    this.#turns = turns;
  }

  /** Today and this month. */
  async used(): Promise<Pick<DeepSeekUse, "today" | "month">> {
    const today = this.#turns.clock().toISOString().slice(0, 10);
    const { rows } = await this.#turns.db.query<DeepSeekUse["month"] & { today: number; tokens: number }>(
      `select coalesce(sum(calls), 0) as calls, coalesce(sum(input), 0) as input,
        coalesce(sum(cached), 0) as cached, coalesce(sum(output), 0) as output,
        coalesce(sum(calls) filter (where day = $1), 0) as today,
        coalesce(sum(input + output) filter (where day = $1), 0) as tokens
       from usage where day between $2 and $1`,
      [today, `${today.slice(0, 7)}-01`],
    );
    const { today: calls, tokens, ...month } = rows[0];
    return { today: { calls, tokens }, month };
  }

  /** One call. */
  async add({ input, cached, output }: Tokens): Promise<void> {
    await this.#turns.db.query(
      `insert into usage (day, calls, input, cached, output) values ($1, 1, $2, $3, $4)
       on conflict (day) do update set calls = usage.calls + 1, input = usage.input + excluded.input,
        cached = usage.cached + excluded.cached, output = usage.output + excluded.output`,
      [this.#turns.clock().toISOString().slice(0, 10), input, cached, output],
    );
  }
}
