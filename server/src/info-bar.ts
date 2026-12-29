// The row at the top of the glasses: time, battery, and how many cards wait. It is no card, and no module.
import { type Controls, INFO_BAR_DEFAULT, INPUTS, type InfoBarData, type InfoBarSettings, isTap, offsetMinutes } from "../../shared/contract.ts";
import { QUESTION } from "./cards.ts";
import { writeLog } from "./log.ts";
import { type State, type Turns, switches } from "./turns.ts";

/** What each press and tap does now: taps nothing, unless they are switched on. */
export const controlsNow = (state: Pick<State, "info_bar" | "features">): Controls => {
  const { controls } = { ...INFO_BAR_DEFAULT, ...state.info_bar };
  if (switches(state).taps) return controls;
  return Object.fromEntries(INPUTS.map((input) => [input, isTap(input) ? "none" : controls[input]])) as Controls;
};

export class InfoBar {
  #turns: Turns;

  constructor(turns: Turns) {
    this.#turns = turns;
  }

  async settings(): Promise<InfoBarSettings> {
    const { rows } = await this.#turns.db.query<State>("select info_bar from state where id = 1");
    return { ...INFO_BAR_DEFAULT, ...rows[0].info_bar }; // a newer setting may be missing
  }

  save(settings: InfoBarSettings): Promise<InfoBarSettings> {
    return this.#turns.locked(async ({ sql, now }) => {
      await sql.query("update state set info_bar = $1 where id = 1", [JSON.stringify(settings)]);
      await writeLog(sql, now, { what: "info-bar" });
      return settings;
    });
  }

  /** For glasses that are lit. It only counts what waits: that stays waiting, and nothing is logged. */
  now(reported?: number): Promise<InfoBarData> {
    return this.#turns.locked(async ({ sql, now, state }) => {
      const battery = reported ?? state.battery;
      await sql.query("update state set last_seen_at = $1, battery = $2 where id = 1", [now.toISOString(), battery]);
      const { rows } = await sql.query<{ questions: number; cards: number }>(
        `select count(*) filter (where ${QUESTION})::int as questions,
          count(*) filter (where not ${QUESTION})::int as cards
         from cards where status = 'held' or (${QUESTION} and status = 'delivered')`,
      );
      const show = { ...INFO_BAR_DEFAULT, ...state.info_bar };
      const { agents, todo } = switches(state);
      return { show, utc: Math.floor(now.getTime() / 1000), offset_min: offsetMinutes(show.timezone, now), ...rows[0], battery, talk: agents || todo, controls: controlsNow(state) };
    });
  }
}
