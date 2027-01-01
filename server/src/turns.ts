// The lock that everything about cards goes through, and the one row of settings that it holds.
import { type Feature, FEATURES, type Features, TIME_STYLE, type TimeStyle } from "../../shared/contract.ts";
import { QUESTION } from "./cards.ts";
import { Changes } from "./changes.ts";
import type { Db, Sql } from "./db.ts";

export interface State {
  info_bar: Partial<TimeStyle> | null; // what the glasses last said, if ever
  features: Partial<Features> | null;
  last_seen_at: Date | null;
  battery: number | null;
}
/** One change, or one look: a transaction, with the time and the settings at its start. */
export interface Turn {
  sql: Sql;
  now: Date;
  state: State;
  on: Features;
}
const GONE = `expires_at <= $1 and (status in ('queued', 'held') or (${QUESTION} and status = 'delivered'))`;
type Work<T> = (turn: Turn) => Promise<T>;

/** How the wearer reads the time. */
export const timeStyle = ({ info_bar }: Pick<State, "info_bar">): TimeStyle => ({ ...TIME_STYLE, ...info_bar });

/** What was switched, or else its default. A switch that no longer exists is left out. */
export const switches = ({ features }: Pick<State, "features">): Features =>
  Object.fromEntries(Object.entries(FEATURES).map(([name, first]) => [name, features?.[name as Feature] ?? first])) as Features;

export async function readFeatures(db: Db): Promise<Features> {
  return switches((await db.query<State>("select features from state where id = 1")).rows[0]);
}

export class Turns {
  readonly db: Db;
  readonly clock: () => Date;
  readonly changes = new Changes();
  readonly missing: Partial<Record<Feature, string>>;

  /** `missing`: what can't be switched on, and why. Those switches count as off. */
  constructor(db: Db, clock: () => Date, missing: Turns["missing"] = {}) {
    this.db = db;
    this.clock = clock;
    this.missing = missing;
  }

  on(state: Pick<State, "features">): Features {
    const on = switches(state);
    for (const feature in this.missing) on[feature as Feature] = false;
    return on;
  }

  /**
   * Every use of cards is a transaction, and those happen one at a time:
   * no two answers, repeats or counts can race. Expired cards are closed on the way in.
   */
  locked<T>(work: Work<T>): Promise<T> {
    return this.db.transaction(async (sql) => {
      const { rows } = await sql.query<State>("select info_bar, features, last_seen_at, battery from state where id = 1");
      const now = this.clock();
      await sql.query(
        `insert into log (at, what, card_id) select expires_at, 'expired', id from cards where ${GONE}`,
        [now.toISOString()],
      );
      await sql.query(`update cards set status = 'expired' where ${GONE}`, [now.toISOString()]);
      return work({ sql, now, state: rows[0], on: this.on(rows[0]) });
    });
  }

  /** `locked`, and then wakes the long polls. Even after an error, since the commit may have worked. */
  async changing<T>(work: Work<T>): Promise<T> {
    try {
      return await this.locked(work);
    } finally {
      this.changes.announce();
    }
  }
}
