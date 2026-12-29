// What the wearer chose: the gate's limits and the switches. And how the glasses are doing.
import { HTTPException } from "hono/http-exception";
import type { Feature, Features, GateSettings } from "../../shared/contract.ts";
import { QUESTION } from "./cards.ts";
import { controlsNow } from "./info-bar.ts";
import { writeLog } from "./log.ts";
import { countLit } from "./screen.ts";
import type { State, Turns } from "./turns.ts";

export class Settings {
  #turns: Turns;

  constructor(turns: Turns) {
    this.#turns = turns;
  }

  async gate(): Promise<GateSettings> {
    return (await this.#turns.db.query<State>("select gate from state where id = 1")).rows[0].gate;
  }

  saveGate(gate: GateSettings): Promise<GateSettings> {
    return this.#turns.locked(async ({ sql, now }) => {
      await sql.query("update state set gate = $1 where id = 1", [JSON.stringify(gate)]);
      await writeLog(sql, now, { what: "gate" });
      return gate;
    });
  }

  /** Pressing a switch that is already there changes nothing. It wakes agents that wait. */
  switch(feature: Feature, on: boolean): Promise<Features> {
    return this.#turns.changing(async ({ sql, now, state, on: before }) => {
      if (feature === "helper" && on && !this.#turns.helperReady) {
        throw new HTTPException(409, { message: "Helm's own agent needs a DeepSeek key in the server's settings first." });
      }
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
        `select count(*) filter (where status = 'queued')::int as queued,
          count(*) filter (where status = 'held')::int as held,
          count(*) filter (where ${QUESTION})::int as open_asks
         from cards where status in ('queued', 'held', 'delivered')`,
      );
      return {
        device: { last_seen_at: state.last_seen_at?.toISOString() ?? null, battery: state.battery },
        counts: rows[0],
        now_last_hour: await countLit(sql, now),
        features: on,
        controls: controlsNow(state),
      };
    });
  }
}
