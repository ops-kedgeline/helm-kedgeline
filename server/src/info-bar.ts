// The row at the top of the glasses: time, battery, and how many cards wait. It is no card, and no module.
import type { z } from "zod";
import { canTalk, type InfoBarData, menuOf, offsetMinutes } from "../../shared/contract.ts";
import { QUESTION } from "./cards.ts";
import type { InfoBarRequest } from "./input.ts";
import { type Turns, timeStyle } from "./turns.ts";

export class InfoBar {
  #turns: Turns;

  constructor(turns: Turns) {
    this.#turns = turns;
  }

  /** For glasses that are lit. It only counts what waits: that stays waiting, and nothing is logged.
   *  What they say of themselves is kept, for everything else that shows a time. */
  now({ battery: reported, ...style }: z.output<typeof InfoBarRequest>): Promise<InfoBarData> {
    return this.#turns.locked(async ({ sql, now, state, on }) => {
      const battery = reported ?? state.battery;
      const { timezone, hours24 } = { ...timeStyle(state), ...style };
      await sql.query("update state set last_seen_at = $1, battery = $2, info_bar = $3 where id = 1", [now.toISOString(), battery, JSON.stringify({ timezone, hours24 })]);
      const { rows } = await sql.query<{ questions: number; cards: number }>(
        `select count(*) filter (where ${QUESTION}) as questions,
          count(*) filter (where not ${QUESTION}) as cards
         from cards where status = 'held' or (${QUESTION} and status = 'delivered')`,
      );
      return { hours24, utc: Math.floor(now.getTime() / 1000), offset_min: offsetMinutes(timezone, now), ...rows[0], battery, talk: canTalk(on), menu: menuOf(on), clock: on.clock };
    });
  }
}
