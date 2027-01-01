// The switches, and how the glasses are doing.
import { HTTPException } from "hono/http-exception";
import type { Feature, Features } from "../../shared/contract.ts";
import { QUESTION } from "./cards.ts";
import { writeLog } from "./log.ts";
import { countLit } from "./screen.ts";
import type { Turns } from "./turns.ts";

export class Settings {
  #turns: Turns;

  constructor(turns: Turns) {
    this.#turns = turns;
  }

  /** Pressing a switch that is already there changes nothing. It wakes agents that wait. */
  switch(feature: Feature, on: boolean): Promise<Features> {
    return this.#turns.changing(async ({ sql, now, state, on: before }) => {
      const missing = this.#turns.missing[feature];
      if (on && missing) throw new HTTPException(409, { message: missing });
      if (before[feature] === on) return before;
      const features = { ...state.features, [feature]: on };
      await sql.query("update state set features = $1 where id = 1", [JSON.stringify(features)]);
      await writeLog(sql, now, { what: "feature", note: `${feature} ${on ? "on" : "off"}` });
      return this.#turns.on({ features });
    });
  }

  status() {
    return this.#turns.locked(async ({ sql, now, state, on }) => {
      const { rows } = await sql.query<{ queued: number; held: number; open_asks: number }>(
        `select count(*) filter (where status = 'queued') as queued,
          count(*) filter (where status = 'held') as held,
          count(*) filter (where ${QUESTION}) as open_asks
         from cards where status in ('queued', 'held', 'delivered')`,
      );
      return {
        device: { last_seen_at: state.last_seen_at?.toISOString() ?? null, battery: state.battery },
        counts: rows[0],
        now_last_hour: await countLit(sql, now),
        features: on,
      };
    });
  }
}
