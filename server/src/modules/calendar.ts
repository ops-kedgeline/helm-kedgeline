// The calendar. It opens on "today" with what is left of today, and then tomorrow. Helm only reads it.
import { type CalendarContext, type CalendarEvent, INFO_BAR_DEFAULT, type ListPage, listItem, listPages, offsetMinutes } from "../../../shared/contract.ts";
import { CalendarFailure, type Login, createICloud } from "../icloud.ts";
import type { Responses } from "../responses.ts";
import { tidy } from "../text.ts";
import type { State, Turn, Turns } from "../turns.ts";
import type { Draft, Module, Reaction } from "./module.ts";

const DAY_MS = 86_400_000;
const FRESH_MS = 5 * 60_000;
const EVENTS_MAX = 40;
const TITLE_LINES = 3;

export class CalendarModule implements Module {
  readonly id = "calendar";
  readonly opensOn = /^[^\p{L}\p{N}]*today(?![\p{L}\p{N}'-])/iu;
  #turns: Turns;
  #responses: Responses;
  #read: ReturnType<typeof createICloud> | undefined;
  #reading: Promise<void> | undefined;
  // In memory only, so that nobody's calendar lies in the database. What was looked at is on its card.
  #kept: { at: number; events: CalendarEvent[] } | undefined;
  #problem = "";

  constructor({ turns, responses, login, fetch }: { turns: Turns; responses: Responses; login?: Login; fetch?: typeof globalThis.fetch }) {
    this.#turns = turns;
    this.#responses = responses;
    this.#read = login && createICloud(login, fetch);
  }

  prepare(): Promise<void> {
    return (this.#reading ??= this.#refresh().finally(() => (this.#reading = undefined)));
  }

  async #refresh(): Promise<void> {
    if (!this.#read) return;
    try {
      const { rows } = await this.#turns.db.query<State>("select info_bar, features from state where id = 1");
      const now = this.#turns.clock().getTime();
      if (!this.#turns.on(rows[0]).calendar || (this.#kept && now - this.#kept.at < FRESH_MS)) return;
      this.#kept = undefined;
      // A day more on both sides, because an event that lasts all day has no time zone
      const events = await this.#read(new Date(now - DAY_MS), new Date(now + 3 * DAY_MS), timezoneOf(rows[0]));
      this.#kept = { at: now, events };
    } catch (error) {
      this.#problem = error instanceof CalendarFailure ? error.message : "The calendar can't be read";
      console.error(`Calendar: ${this.#problem}`);
    }
  }

  async open({ state, now }: Turn): Promise<Draft> {
    if (!this.#kept) return { source: "Calendar", text: this.#problem };
    const { hours24 } = { ...INFO_BAR_DEFAULT, ...state.info_bar };
    const { pages, body, events } = agenda(this.#kept.events, now, timezoneOf(state), hours24);
    return {
      source: "Calendar", text: "Calendar", body, pages: pages.map(({ text }) => text),
      context: pages.map(({ ids }) => ids.map((id) => events[Number(id)])),
    };
  }

  async respond(turn: Turn, { card, page, option, text }: Reaction): Promise<false | void> {
    if (!turn.on.agents) return false;
    const context: CalendarContext = { events: (card.context as CalendarEvent[][] | null)?.[page] ?? [] };
    await this.#responses.add(turn, { option, text, card, context, source: null });
  }
}

const timezoneOf = ({ info_bar }: Pick<State, "info_bar">) => info_bar?.timezone ?? INFO_BAR_DEFAULT.timezone;

/** What is left of today, then tomorrow, for the glasses and in full. The ids on a page are places in `events`. */
export function agenda(all: CalendarEvent[], now: Date, timezone: string, hours24: boolean): { pages: ListPage[]; body: string | null; events: CalendarEvent[] } {
  const local = (at: string) => new Date(Date.parse(at) + offsetMinutes(timezone, new Date(at)) * 60_000).toISOString();
  const today = local(now.toISOString()).slice(0, 10);
  const next = (day: string) => new Date(Date.parse(day) + DAY_MS).toISOString().slice(0, 10);

  /** Its time on that day, "" if it goes on all day or began before, or null if it is on another. */
  const timeOn = (day: string, { start, end, all_day }: CalendarEvent): string | null => {
    if (all_day) return start <= day && end > day ? "" : null;
    if (day === today && end <= now.toISOString() && start < now.toISOString()) return null; // over
    const from = local(start);
    if (from.slice(0, 10) === day) return hours24 ? from.slice(11, 16) : `${Number(from.slice(11, 13)) % 12 || 12}${from.slice(13, 16)}`.padStart(5);
    return from < day && (day === today || local(end) >= next(day)) ? "" : null;
  };
  const on = (day: string) =>
    all
      .flatMap((event) => {
        const time = timeOn(day, event);
        return time === null ? [] : [{ event, mark: time ? `${time} ` : "- ", key: time ? event.start : "" }];
      })
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      // The same event can be in two calendars
      .filter(({ event, mark }, i, sorted) => sorted.findIndex((other) => other.mark === mark && other.event.title === event.title) === i);

  const [rest, tomorrow] = [on(today), on(next(today))];
  const items = [...rest, ...tomorrow].slice(0, EVENTS_MAX).map(({ event, mark }, i) => {
    const heading = i === rest.length ? [...(rest.length ? [] : ["Nothing more today"]), "Tomorrow"] : [];
    const title = tidy(event.title) || "No title";
    return { id: `${i}`, event, lines: [...heading, ...listItem(mark, title, TITLE_LINES)], full: [...heading, mark + (event.title || title)] };
  });
  if (!items.length) return { pages: [{ text: "Nothing today\nor tomorrow", ids: [] }], body: null, events: [] };
  return { pages: listPages(items), body: items.flatMap(({ full }) => full).join("\n"), events: items.map(({ event }) => event) };
}
