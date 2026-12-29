// iCloud Calendar over CalDAV. Only ever reads: which calendars there are, and their events for a few days.
import { type CalendarEvent, offsetMinutes } from "../../shared/contract.ts";

export interface Login {
  user: string; // the Apple Account's email address
  password: string; // an app-specific one
}
/** Its message is safe to log and to show on the glasses. */
export class CalendarFailure extends Error {}

const START = "https://caldav.icloud.com/";
const TIMEOUT_MS = 8_000; // for everything together. The bridge forgets a reply after 10 s
const TITLE_MAX = 200;

/** Gives a function that reads the events that touch these days. It looks up the calendars once. */
export function createICloud({ user, password }: Login, fetch = globalThis.fetch) {
  const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  let calendars: URL[] | undefined;

  async function ask(method: string, url: URL, depth: 0 | 1, body: string, signal: AbortSignal): Promise<string> {
    // The answers say where to ask next. The password goes to Apple and nobody else.
    if (url.protocol !== "https:" || !/(^|\.)icloud\.com$/.test(url.hostname)) throw new CalendarFailure("iCloud gave an address that is not its own");
    const headers = { authorization, depth: String(depth), "content-type": "application/xml; charset=utf-8" };
    const response = await fetch(url, { method, headers, body: `<?xml version="1.0"?>${body}`, redirect: "error", signal });
    if (response.status === 401) throw new CalendarFailure("iCloud refused the password");
    if (!response.ok) throw new CalendarFailure(`iCloud error ${response.status}`);
    return response.text();
  }

  /** The way there: the account, then where it keeps its calendars, then those that hold events. */
  async function find(signal: AbortSignal): Promise<URL[]> {
    const step = async (from: URL, name: string, namespace: string) => {
      const xml = await ask("PROPFIND", from, 0, `<propfind xmlns="DAV:"><prop><x:${name} xmlns:x="${namespace}"/></prop></propfind>`, signal);
      const [href] = inside(xml, name).flatMap((found) => inside(found, "href"));
      if (!href) throw new CalendarFailure("iCloud showed no calendars");
      return new URL(plain(href), from);
    };
    const home = await step(await step(new URL(START), "current-user-principal", "DAV:"), "calendar-home-set", CALDAV);
    const xml = await ask("PROPFIND", home, 1, `<propfind xmlns="DAV:"><prop><resourcetype/><c:supported-calendar-component-set xmlns:c="${CALDAV}"/></prop></propfind>`, signal);
    return inside(xml, "response")
      .filter((one) => inside(one, "resourcetype").some((type) => /<(?:[\w-]+:)?calendar[\s/>]/.test(type)))
      .filter((one) => /name=["']VEVENT["']/.test(one) || !/name=["']V/.test(one)) // the others are lists of reminders
      .map((one) => new URL(plain(inside(one, "href")[0]), home));
  }

  return async function read(from: Date, to: Date, timezone: string): Promise<CalendarEvent[]> {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const range = `start="${stamp(from)}" end="${stamp(to)}"`;
    // "expand" has Apple work out the events that repeat
    const query = `<c:calendar-query xmlns="DAV:" xmlns:c="${CALDAV}"><prop><c:calendar-data><c:expand ${range}/></c:calendar-data></prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range ${range}/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`;
    try {
      calendars ??= await find(signal);
      const answers = await Promise.all(calendars.map((url) => ask("REPORT", url, 1, query, signal)));
      return answers.flatMap((xml) => inside(xml, "calendar-data").flatMap((data) => readEvents(plain(data), timezone)));
    } catch (error) {
      calendars = undefined; // one may be gone
      if (error instanceof CalendarFailure) throw error;
      const slow = error instanceof Error && error.name === "TimeoutError";
      throw new CalendarFailure(slow ? "iCloud took too long" : "iCloud can't be reached");
    }
  };
}

const CALDAV = "urn:ietf:params:xml:ns:caldav";
const stamp = (at: Date) => at.toISOString().replace(/[-:]|\.\d+/g, "");

/** What is inside each of these elements, whatever prefix they have. */
function inside(xml: string, name: string): string[] {
  const tag = `(?:[\\w-]+:)?${name}`;
  return [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*[^/>])?>([^]*?)</${tag}\\s*>`, "g"))].map((match) => match[1]);
}

const NAMED: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
/** The text of an element. */
function plain(xml: string): string {
  const literal = /^\s*<!\[CDATA\[([^]*)\]\]>\s*$/.exec(xml);
  if (literal) return literal[1];
  return xml.trim().replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w+));/gi, (whole, hex, decimal, name) => {
    if (name) return NAMED[name] ?? whole;
    const code = hex ? parseInt(hex, 16) : Number(decimal);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** The events in an iCalendar file. Times without a zone we know are taken in `timezone`. */
export function readEvents(ics: string, timezone: string): CalendarEvent[] {
  const whole = ics.replace(/\r?\n[ \t]/g, "").replace(/^BEGIN:VALARM[^]*?^END:VALARM/gm, ""); // an alarm has a title too
  return [...whole.matchAll(/^BEGIN:VEVENT\r?$([^]*?)^END:VEVENT\r?$/gm)].flatMap(([, event]) => {
    const line = (name: string) => new RegExp(`^${name}((?:;(?:"[^"]*"|[^":\\r\\n])*)?):(.*?)\\r?$`, "mi").exec(event);
    if (/^RRULE/m.test(event)) console.error("iCloud left an event that repeats for us to work out");
    const start = moment(line("DTSTART"), timezone);
    if (!start || line("STATUS")?.[2] === "CANCELLED") return [];
    const all_day = !start.includes("T");
    const end = moment(line("DTEND"), timezone) ?? later(start, line("DURATION")?.[2] ?? (all_day ? "P1D" : "PT0S"));
    const title = (line("SUMMARY")?.[2] ?? "").replace(/\\(.)/g, (_, char: string) => (/n/i.test(char) ? " " : char)).trim();
    return [{ title: title.slice(0, TITLE_MAX), start, end, all_day }];
  });
}

/** A date for all day, or else a time in UTC. */
function moment(line: RegExpExecArray | null, timezone: string): string | null {
  const [, year, month, day, time, hour, minute, second, utc] = /^(\d{4})(\d\d)(\d\d)(T(\d\d)(\d\d)(\d\d)(Z)?)?$/.exec(line?.[2] ?? "") ?? [];
  if (!year) return null;
  if (!time) return `${year}-${month}-${day}`;
  const local = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second);
  const zone = /;TZID="?([^";]+)/i.exec(line![1])?.[1] ?? timezone;
  return new Date(utc ? local : toUtc(local, zone, timezone)).toISOString();
}

function toUtc(local: number, zone: string, otherwise: string): number {
  try {
    const guess = local - offsetMinutes(zone, new Date(local)) * 60_000;
    return local - offsetMinutes(zone, new Date(guess)) * 60_000; // again, because summer time may begin or end in between
  } catch {
    return toUtc(local, otherwise, "UTC"); // a name that only another calendar program knows
  }
}

function later(start: string, duration: string): string {
  const [, weeks, days, hours, minutes, seconds] = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(duration) ?? [];
  const n = (value?: string) => Number(value ?? 0);
  const end = new Date(Date.parse(start) + ((((n(weeks) * 7 + n(days)) * 24 + n(hours)) * 60 + n(minutes)) * 60 + n(seconds)) * 1000).toISOString();
  return start.includes("T") ? end : end.slice(0, 10);
}
