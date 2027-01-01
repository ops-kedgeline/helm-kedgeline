// The calendar: what Apple's server is asked and answers, and what of it reaches the glasses.
import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import * as fc from "fast-check";
import { type CalendarEvent, PAGE_LINES, textWidth, widthOf } from "../../shared/contract.ts";
import { createICloud, readEvents } from "../src/icloud.ts";
import { agenda } from "../src/modules/calendar.ts";
import { HOUR, MINUTE, setup } from "./helper.ts";

const errors = mock.method(console, "error", () => {});
const logged = () => errors.mock.calls.map((call) => call.arguments.join(" "));
beforeEach(() => errors.mock.resetCalls());

const LOGIN = { user: "me@example.com", password: "abcd-efgh" };
const ics = (...events: string[]) => ["BEGIN:VCALENDAR", ...events.flatMap((event) => ["BEGIN:VEVENT", ...event.split("\n"), "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");
const at = (start: string, end: string, title: string) => `DTSTART:${start}\nDTEND:${end}\nSUMMARY:${title}`;
const xml = (body: string, status = 207) => new Response(`<?xml version="1.0"?><multistatus xmlns="DAV:">${body}</multistatus>`, { status });
const answer = (href: string, prop: string) => `<response><href>${href}</href><propstat><prop>${prop}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll("\r", "&#13;");

/** Answers as iCloud does: two calendars, a list of reminders and the inbox. `events` belong to the first. */
function pretend(events: () => string | Response = () => ics()) {
  const asked: { method: string; url: string; init: RequestInit }[] = [];
  const home = "https://p42-caldav.icloud.com:443/123/calendars/";
  const calendar = (name: string, holds: string) =>
    answer(`/123/calendars/${name}/`, `<resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype><supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="${holds}"/></supported-calendar-component-set>`);
  const fake = async (input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    asked.push({ method: init.method!, url, init });
    if (init.method === "REPORT") {
      const found = url.includes("/home/") ? events() : ics();
      return typeof found === "string" ? xml(answer("/x.ics", `<C:calendar-data xmlns:C="urn:ietf:params:xml:ns:caldav">${escaped(found)}</C:calendar-data>`)) : found;
    }
    if (url === "https://caldav.icloud.com/") return xml(answer("/", "<current-user-principal><href>/123/principal/</href></current-user-principal>"));
    if (url.endsWith("/principal/")) return xml(answer("/123/principal/", `<calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">${home}</href></calendar-home-set>`));
    return xml(answer("/123/calendars/", "<resourcetype><collection/></resourcetype>") + calendar("home", "VEVENT") + calendar("work", "VEVENT") + calendar("chores", "VTODO") + answer("/123/calendars/inbox/", '<resourcetype><collection/><schedule-inbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>'));
  };
  return { asked, fetch: fake as typeof fetch };
}

const [FROM, TO] = [new Date("2026-01-14T12:00:00Z"), new Date("2026-01-18T12:00:00Z")];

test("finds the calendars once, and only reads", async () => {
  const { asked, fetch } = pretend(() => ics(at("20260115T140000Z", "20260115T150000Z", "Tea & <cake>")));
  const read = createICloud(LOGIN, fetch);
  const events = [{ title: "Tea & <cake>", start: "2026-01-15T14:00:00.000Z", end: "2026-01-15T15:00:00.000Z", all_day: false }];
  assert.deepEqual(await read(FROM, TO, "UTC"), events);
  assert.deepEqual(asked.map(({ method, url }) => `${method} ${url}`), [
    "PROPFIND https://caldav.icloud.com/", "PROPFIND https://caldav.icloud.com/123/principal/", "PROPFIND https://p42-caldav.icloud.com/123/calendars/",
    "REPORT https://p42-caldav.icloud.com/123/calendars/home/", "REPORT https://p42-caldav.icloud.com/123/calendars/work/",
  ]);
  for (const { init, url } of asked) {
    assert.equal((init.headers as any).authorization, `Basic ${btoa("me@example.com:abcd-efgh")}`);
    assert.equal(init.redirect, "error");
    assert.ok(!url.includes("abcd") && !String(init.body).includes("abcd"));
  }
  assert.match(String(asked[3].init.body), /<c:expand start="20260114T120000Z" end="20260118T120000Z"\/>/);
  await read(FROM, TO, "UTC");
  assert.equal(asked.length, 7, "from then on one request for each calendar");
});

test("the password goes to Apple only", async () => {
  for (const href of ["https://evil.example/", "https://icloud.com.evil.example/", "http://caldav.icloud.com/x", "https://evilicloud.com/"]) {
    const asked: string[] = [];
    const fake = async (url: unknown) => (asked.push(String(url)), xml(answer("/", `<current-user-principal><href>${href}</href></current-user-principal>`)));
    await assert.rejects(createICloud(LOGIN, fake as typeof fetch)(FROM, TO, "UTC"), /not its own/, href);
    assert.deepEqual(asked, ["https://caldav.icloud.com/"]);
  }
});

test("says what went wrong, without the password, and looks the calendars up again", async () => {
  const cases: [() => Response | Promise<Response>, string][] = [
    [() => new Response("", { status: 401 }), "iCloud refused the password"],
    [() => new Response("", { status: 503 }), "iCloud error 503"],
    [() => xml(""), "iCloud showed no calendars"],
    [() => Promise.reject(new TypeError("fetch failed: abcd-efgh")), "iCloud can't be reached"],
    [() => Promise.reject(new DOMException("", "TimeoutError")), "iCloud took too long"],
  ];
  for (const [respond, message] of cases) await assert.rejects(createICloud(LOGIN, (async () => respond()) as typeof fetch)(FROM, TO, "UTC"), { message });
  let events: string | Response = new Response("", { status: 404 });
  const { asked, fetch } = pretend(() => events);
  const read = createICloud(LOGIN, fetch);
  await assert.rejects(read(FROM, TO, "UTC"), { message: "iCloud error 404" });
  events = ics();
  assert.deepEqual(await read(FROM, TO, "UTC"), []);
  assert.equal(asked.filter(({ url }) => url === "https://caldav.icloud.com/").length, 2);
});

test("readEvents: times, zones, whole days, folded and escaped titles", () => {
  const one = (event: string, timezone = "UTC") => readEvents(ics(event), timezone)[0];
  const when = (event: string, timezone?: string) => [one(event, timezone).start, one(event, timezone).end];
  assert.deepEqual(one("SUMMARY:Lunch\\, then a\\nwalk\\; 1\\\\2\nDTSTART:20260115T120000Z\nDTEND:20260115T130000Z").title, "Lunch, then a walk; 1\\2");
  assert.equal(one("SUMMARY;LANGUAGE=en:A long\n  title\nDTSTART:20260115T120000Z").title, "A long title");
  assert.deepEqual(one("DTSTART;VALUE=DATE:20260115\nDTEND;VALUE=DATE:20260117\nSUMMARY:Fair"), { title: "Fair", start: "2026-01-15", end: "2026-01-17", all_day: true });
  assert.deepEqual(when("DTSTART;VALUE=DATE:20260131"), ["2026-01-31", "2026-02-01"]);
  assert.deepEqual(when('DTSTART;TZID="America/New_York":20260115T090000\nDTEND;TZID=Europe/Berlin:20260115T160000'), ["2026-01-15T14:00:00.000Z", "2026-01-15T15:00:00.000Z"]);
  assert.deepEqual(when("DTSTART:20260115T090000\nDURATION:PT1H30M", "Asia/Kolkata"), ["2026-01-15T03:30:00.000Z", "2026-01-15T05:00:00.000Z"], "no zone: the wearer's");
  assert.deepEqual(when("DTSTART;TZID=Eastern Standard Time:20260115T090000", "Asia/Kolkata")[0], "2026-01-15T03:30:00.000Z", "a zone nobody knows: the same");
  assert.deepEqual(when("DTSTART;TZID=Europe/Berlin:20260329T033000")[0], "2026-03-29T01:30:00.000Z", "an hour after summer time began");
  assert.equal(one("BEGIN:VALARM\nSUMMARY:Alarm\nTRIGGER:-PT5M\nEND:VALARM\nSUMMARY:Real\nDTSTART:20260115T120000Z").title, "Real");
  assert.equal(one("DTSTART:20260115T120000Z").title, "");
  assert.deepEqual(readEvents(ics("SUMMARY:Off\nSTATUS:CANCELLED\nDTSTART:20260115T120000Z", "SUMMARY:No time"), "UTC"), []);
  assert.deepEqual(logged(), []);
  readEvents(ics("DTSTART:20260115T120000Z\nRRULE:FREQ=DAILY"), "UTC");
  assert.deepEqual(logged(), ["iCloud left an event that repeats for us to work out"]);
});

const event = (start: string, end: string, title: string): CalendarEvent => {
  const all_day = !start.includes("T");
  return { title, all_day, start: all_day ? start : new Date(start).toISOString(), end: all_day ? end : new Date(end).toISOString() };
};
const NOW = new Date("2026-01-15T12:00:00Z");
const lines = (events: CalendarEvent[], timezone = "UTC", hours24 = true, now = NOW) =>
  agenda(events, now, timezone, hours24).pages.flatMap(({ text }) => text.split("\n").map((line) => line.trimEnd()));

test("agenda: what is left of today, then tomorrow", () => {
  const events = [
    event("2026-01-16T09:00Z", "2026-01-16T09:15Z", "Standup"),
    event("2026-01-15T16:30Z", "2026-01-15T17:00Z", "Call Ann about the berth"),
    event("2026-01-15T11:30Z", "2026-01-15T12:30Z", "Going on now"),
    event("2026-01-15T11:00Z", "2026-01-15T12:00Z", "Over"),
    event("2026-01-14T20:00Z", "2026-01-15T13:00Z", "Night shift"),
    event("2026-01-16", "2026-01-17", "Ann's birthday"),
    event("2026-01-15", "2026-01-16", "Fair"),
    event("2026-01-14", "2026-01-15", "Yesterday"),
    event("2026-01-17T09:00Z", "2026-01-17T10:00Z", "Too far"),
  ];
  assert.deepEqual(lines(events), [
    "- Night shift", "- Fair", "11:30 Going on now", "16:30 Call Ann about the berth", "Tomorrow", "- Ann's birthday", "09:00 Standup",
  ]);
  const { pages, events: shown, body } = agenda(events, NOW, "UTC", true);
  assert.deepEqual(pages[0].ids.map((id) => shown[Number(id)].title), ["Night shift", "Fair", "Going on now", "Call Ann about the berth", "Ann's birthday", "Standup"]);
  assert.equal(body, "- Night shift\n- Fair\n11:30 Going on now\n16:30 Call Ann about the berth\nTomorrow\n- Ann's birthday\n09:00 Standup");
});

test("agenda: nothing, odd events, the wearer's day and clock", () => {
  assert.deepEqual(lines([]), ["Nothing today or tomorrow"]);
  const late = event("2026-01-16T03:30Z", "2026-01-16T04:00Z", "Late show");
  assert.deepEqual(lines([late]), ["Nothing more today", "Tomorrow", "03:30 Late show"]);
  assert.deepEqual(lines([late], "America/New_York"), ["22:30 Late show"], "still today there");
  assert.deepEqual(lines([late], "America/New_York", false), ["10:30 Late show"]);
  assert.deepEqual(lines([event("2026-01-15T14:00Z", "2026-01-15T15:00Z", "Tea")], "UTC", false), ["2:00 Tea"]);
  assert.deepEqual(lines([event("2026-01-15T12:00Z", "2026-01-15T12:00Z", "Reminder")]), ["12:00 Reminder"], "no length, and right now");
  assert.deepEqual(lines([event("2026-01-15T14:00Z", "2026-01-18T15:00Z", "Voyage")]), ["14:00 Voyage", "Tomorrow", "- Voyage"]);
  assert.deepEqual(lines([event("2026-01-15T23:00Z", "2026-01-16T01:00Z", "Party")]), ["23:00 Party"], "not again tomorrow");
  const tea = event("2026-01-15T14:00Z", "2026-01-15T15:00Z", "Tea");
  assert.deepEqual(lines([tea, tea]), ["14:00 Tea"], "in two calendars");
  assert.deepEqual(lines([event("2026-01-15T14:00Z", "2026-01-15T15:00Z", " ")]), ["14:00 No title"]);
});

test("agenda: whatever is in it, every page fits the glasses and no event is lost or split", () => {
  const some = fc.record({ title: fc.string({ maxLength: 80, unit: "grapheme" }), hour: fc.integer({ min: 0, max: 47 }), all_day: fc.boolean() });
  fc.assert(
    fc.property(fc.array(some, { maxLength: 30 }), fc.boolean(), (list, hours24) => {
      const start = Date.parse("2026-01-15T12:00:00Z");
      const events = list.map(({ title, hour, all_day }, i) => {
        const from = new Date(start + (hour % 36) * HOUR).toISOString();
        const name = `${i} ${title}`;
        return all_day ? event(from.slice(0, 10), "2026-01-17", name) : event(from, new Date(Date.parse(from) + 30 * MINUTE).toISOString(), name);
      });
      const { pages, events: shown } = agenda(events, NOW, "UTC", hours24);
      for (const { text } of pages) {
        const page = text.split("\n");
        assert.ok(page.length <= PAGE_LINES && page.every((line) => widthOf(line) <= textWidth([])), text);
        assert.match(text, /^[\x20-\x7e\n]+$/);
      }
      assert.deepEqual(new Set(shown.map(({ title }) => title)), new Set(shown.length < 40 ? events.map(({ title }) => title) : shown.map(({ title }) => title)));
      assert.deepEqual(pages.flatMap(({ ids }) => ids), shown.map((_, i) => `${i}`));
    }),
  );
});

/** The app with a pretend iCloud. */
async function withCalendar(events?: () => string | Response) {
  const icloud = pretend(events);
  const t = await setup(undefined, undefined, { icloud: LOGIN, fetch: icloud.fetch });
  const today = async (text = "today", fields = {}) => (await t.say(text, fields)).body.card;
  return { ...t, asked: icloud.asked, today };
}

test("“today” opens it, and what is said about it goes to an agent with the events on that page", async () => {
  const t = await withCalendar(() => ics(at("20260115T140000Z", "20260115T150000Z", "Dentist"), ...Array.from({ length: 11 }, (_, i) => at(`20260116T${10 + i}0000Z`, `20260116T${10 + i}3000Z`, `Watch ${i}`))));
  assert.deepEqual((await t.today()).pages, ["The calendar is off"]);
  assert.equal(t.asked.length, 0, "off = Apple is not asked");
  await t.flip("calendar", true);
  const card = await t.today("Today?");
  assert.deepEqual([card.loops, card.pages.length, card.pages[0].split("\n")[0].trim()], [true, 2, "14:00 Dentist"]);
  await t.say("move it", { card_id: card.id, page: 0 });
  const first = (await t.heard())!;
  assert.deepEqual([first.text, first.card!.module, (first.context as any).events[0]], ["move it", "calendar", event("2026-01-15T14:00Z", "2026-01-15T15:00Z", "Dentist")]);
  assert.match(first.card!.body!, /^14:00 Dentist\nTomorrow\n10:00 Watch 0\n/);
  await t.say("and these?", { card_id: card.id, page: 1 });
  assert.equal((((await t.heard())!.context as any).events as unknown[]).length, 12 - (first.context as any).events.length);
  await t.say("nowhere", { card_id: card.id, page: 7 });
  assert.deepEqual((await t.heard())!.context, { events: [] });
  assert.equal(await t.today("helm today"), undefined, "that is for the agents");
  assert.deepEqual((await t.today("todays news")).pages, ['Say "helm" first, or "today"']);
  await t.flip("agents", false);
  assert.deepEqual((await t.today("move it", { card_id: card.id })).pages, ["Agents are off"]);
  assert.equal((await t.device("POST", "/v1/device/info-bar", {})).body.talk, true, "the calendar listens without agents");
});

test("asks Apple again after 5 minutes, one time for two looks at once", async () => {
  let title = "One";
  const t = await withCalendar(() => ics(at("20260115T140000Z", "20260115T150000Z", title)));
  const reports = () => t.asked.filter(({ method }) => method === "REPORT").length;
  await t.flip("calendar", true);
  await Promise.all([t.today(), t.today()]);
  assert.equal(reports(), 2, "one for each calendar");
  title = "Two";
  t.pass(4 * MINUTE);
  assert.match((await t.today()).pages[0], /One/);
  t.pass(2 * MINUTE);
  assert.match((await t.today()).pages[0], /Two/);
  assert.equal(reports(), 4);
});

test("says on the glasses why there is no calendar, and tries again the next time", async () => {
  let events: string | Response = new Response("", { status: 401 });
  const t = await withCalendar(() => events);
  await t.flip("calendar", true);
  const card = await t.today();
  assert.deepEqual(card.pages, ["iCloud refused the password"]);
  assert.ok(logged().length > 0 && logged().every((line) => line === "Calendar: iCloud refused the password"));
  assert.deepEqual((await t.say("why?", { card_id: card.id })).body, { applied: true });
  assert.deepEqual((await t.heard())!.context, { events: [] });
  events = ics();
  assert.deepEqual((await t.today()).pages, ["Nothing today or tomorrow"]);
});

test("without an Apple Account it can't be switched on, and counts as off", async () => {
  const t = await setup();
  const { status, body } = await t.flip("calendar", true);
  assert.deepEqual([status, body.error], [409, "The calendar needs your Apple Account and an app-specific password in the server's settings first."]);
  await t.db.query(`update state set features = '{"calendar": true, "agents": false}'`);
  assert.equal((await t.api("GET", "/v1/status")).body.features.calendar, false);
  assert.equal((await t.device("POST", "/v1/device/info-bar", {})).body.talk, false);
});
