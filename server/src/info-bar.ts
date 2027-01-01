// The row at the top of the glasses: time, battery, and the titles of the cards that wait. It is no card, and no module.
import type { z } from "zod";
import { COMING_MAX, canTalk, type InfoBarData, isQuestion, menuOf, offsetMinutes, titleOf } from "../../shared/contract.ts";
import { type CardRow, IN_TURN, WAITS } from "./cards.ts";
import type { InfoBarRequest } from "./input.ts";
import { type Turns, timeStyle } from "./turns.ts";

export class InfoBar {
  #turns: Turns;

  constructor(turns: Turns) {
    this.#turns = turns;
  }

  /** For glasses that are lit. It only names what waits: that stays waiting, and nothing is logged.
   *  What they say of themselves is kept, for everything else that shows a time. */
  now({ battery: reported, ...style }: z.output<typeof InfoBarRequest>): Promise<InfoBarData> {
    return this.#turns.locked(async ({ sql, now, state, on }) => {
      const battery = reported ?? state.battery;
      const { timezone, hours24 } = { ...timeStyle(state), ...style };
      await sql.query("update state set last_seen_at = $1, battery = $2, info_bar = $3 where id = 1", [now.toISOString(), battery, JSON.stringify({ timezone, hours24 })]);
      const { rows } = await sql.query<Pick<CardRow, "id" | "module" | "source" | "context" | "options">>(
        `select id, module, source, context, options from cards where ${WAITS} order by ${IN_TURN}`,
      );
      const questions = rows.filter(isQuestion).length;
      const coming = rows.slice(0, COMING_MAX).map((card) => ({ id: card.id, title: titleOf(card) }));
      return { hours24, utc: Math.floor(now.getTime() / 1000), offset_min: offsetMinutes(timezone, now), questions, cards: rows.length - questions, coming, battery, talk: canTalk(on), menu: menuOf(on), clock: on.clock };
    });
  }
}
