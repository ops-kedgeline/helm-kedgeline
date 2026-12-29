import { expect, it } from "vitest";
import type { Card, LogEntry } from "../../shared/contract.ts";
import { mergeLog, updateLog } from "../src/log-state.ts";
import { ago, clockTime, day, expiry, gateReason, isOpen, logLine, outcome, span, statusLabel } from "../src/format.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-01-15T12:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();
const card = (fields: Partial<Card>): Card => ({
  id: "1", module: "agents", pages: null, context: null, text: "Hi", body: null, source: "test", urgency: "normal", options: [], confirm: false, status: "held",
  gate_reason: "held: no rule matched", answer: null, answered_via: null, repeats: 0, created_at: at(0), delivered_at: null,
  answered_at: null, expires_at: null, ...fields,
});

it("says how long in the largest unit that fits", () => {
  expect([0, MIN - 1, MIN, 59 * MIN, HOUR, 47 * HOUR, 48 * HOUR].map(span)).toEqual([
    "under a minute", "under a minute", "1 min", "59 min", "1 h", "47 h", "2 days",
  ]);
  expect(ago(at(-MIN + 1), NOW)).toBe("just now");
  expect(ago(at(5_000), NOW)).toBe("just now"); // the server's clock can be ahead
  expect(ago(at(-3 * HOUR), NOW)).toBe("3 h ago");
});

it("says when something expires", () => {
  expect(expiry(null, NOW)).toBe("does not expire");
  expect(expiry(at(0), NOW)).toBe("expiring now");
  expect(expiry(at(20 * MIN), NOW)).toBe("expires in 20 min");
});

it("knows what is still open", () => {
  expect(isOpen(card({ status: "queued" }))).toBe(true);
  expect(isOpen(card({ status: "delivered" }))).toBe(false); // a card that was shown is done
  expect(isOpen(card({ status: "delivered", options: ["Yes"] }))).toBe(true); // a question still wants an answer
  expect(isOpen(card({ status: "expired", options: ["Yes"] }))).toBe(false);
});

it("leaves out what the status already says", () => {
  expect(gateReason(card({}))).toBe("no rule matched");
  expect(gateReason(card({ status: "delivered", gate_reason: "now: rule 2" }))).toBe("rule 2");
  expect(gateReason(card({ status: "expired" }))).toBe("held: no rule matched");
  expect(gateReason(card({ gate_reason: "held" }))).toBe("held");
});

it("says how each question ended", () => {
  const ask = { options: ["Ship", "Wait"] } as const;
  const ended = (fields: Partial<Card>) => outcome(card({ ...ask, options: [...ask.options], ...fields }));
  expect(ended({ status: "answered", answer: 1, answered_via: "web" })).toBe("You answered: Wait");
  expect(ended({ status: "answered", answer: 0, answered_via: "glasses" })).toBe("Answered on the glasses: Ship");
  expect(ended({ status: "answered", answer: 7, answered_via: "web" })).toBe("You answered: unknown");
  expect(ended({ status: "expired" })).toBe("Expired without an answer");
  expect(ended({ status: "dismissed" })).toBe("Dismissed without an answer");
  expect(ended({ status: "dropped" })).toBe(statusLabel(card({ status: "dropped" })));
});

const entry = (what: LogEntry["what"], fields: Partial<LogEntry> = {}): LogEntry => ({ id: "1", at: at(0), what, note: null, drill: false, card: null, photo_id: null, ...fields });

it("writes every kind of log line in plain words", () => {
  const info = card({ source: "ci" });
  const ask = card({ source: "bot", text: "Ship it?", options: ["Yes"] });
  const line = (what: LogEntry["what"], fields: Partial<LogEntry> = {}) => {
    const { words, said, remark } = logLine(entry(what, fields));
    return [words, said && `“${said}”`, remark && `(${remark})`].filter(Boolean).join(" ");
  };
  expect(line("arrived", { card: info, note: "held: quiet hours" })).toBe("ci sent “Hi” (Held: quiet hours)");
  expect(line("arrived", { card: info, note: "dropped: rule 1" })).toBe("ci sent “Hi” (Dropped: rule 1)");
  expect(line("arrived", { card: info, note: "now: rule 2" })).toBe("ci sent “Hi” (Sent to the glasses: rule 2)");
  expect(line("arrived", { card: ask, note: "now: a question" })).toBe("bot asked “Ship it?” (Sent to the glasses)");
  expect(line("arrived", { note: "odd" })).toBe("Someone sent (odd)");
  expect(line("repeated", { card: info })).toBe("ci sent again “Hi”");
  expect(line("shown", { card: ask })).toBe("Shown on the glasses “Ship it?”");
  expect(line("looked", { card: ask })).toBe("You looked, and saw the question “Ship it?”");
  expect(line("looked", { note: "2 new\nHi\nHo" })).toBe("You looked, and saw “2 new / Hi / Ho”");
  expect(line("looked")).toBe("You looked. Nothing was waiting.");
  expect(line("answered", { card: { ...ask, answered_via: "web" }, note: "Yes" })).toBe("You answered “Yes” to “Ship it?” (In the web app)");
  expect(line("answered", { card: { ...ask, answered_via: "glasses" }, note: "Yes" })).toBe("You answered “Yes” to “Ship it?” (On the glasses)");
  expect(line("later", { card: ask })).toBe("You put off “Ship it?”");
  expect(line("timeout", { card: ask })).toBe("No answer on the glasses to “Ship it?” (It waits until you look again)");
  expect(line("looked", { card: info })).toBe("You looked, and saw “Hi”");
  expect(line("said", { card: info, note: "Try again" })).toBe("You said “Try again” about “Hi”");
  expect(line("said", { note: "Hello" })).toBe("You said “Hello”");
  expect(line("command", { note: "todo" })).toBe("You said the command “todo”");
  expect(line("unheard", { note: "Hello" })).toBe("You said “Hello” (Not a command, or switched off)");
  expect(line("todo", { note: "added: Buy milk: 2 l" })).toBe("Added to the to-do list “Buy milk: 2 l”");
  expect(line("todo", { note: "done: Buy milk" })).toBe("Done, and off the to-do list “Buy milk”");
  expect(line("todo", { note: "odd" })).toBe("Added to the to-do list “odd”");
  expect(line("dismissed", { card: info })).toBe("You dismissed “Hi”");
  expect(line("expired", { card: ask })).toBe("Expired without an answer “Ship it?”");
  expect(line("expired", { card: info })).toBe("Expired “Hi”");
  expect(line("photo", { note: "What is this?" })).toBe("You sent a photo and wrote “What is this?”");
  expect(line("photo")).toBe("You sent a photo.");
  expect(line("gate")).toBe("You changed what may light up.");
  expect(line("info-bar")).toBe("You changed how the glasses work.");
  expect(line("feature", { note: "webhooks off" })).toBe("You switched Webhooks off.");
  expect(line("feature", { note: "todo on" })).toBe("You switched To-do list on.");
  expect(line("feature", { note: "helper off" })).toBe("You switched Helm's own agent off.");
  expect(line("feature", { note: "sextant on" })).toBe("You switched sextant on."); // removed since
  expect(line("backup")).toBe("The backup copy could not be made. (It is tried again every 2 hours)");
  expect(line("on")).toBe("The server came on.");
  expect(line("off", { note: "not used for 5 minutes" })).toBe("The server went off. (Not used for 5 minutes)");
  expect(line("off")).toBe("The server went off.");
});

it("gives the hour and the day where you are", () => {
  const noon = new Date(2026, 0, 5, 9, 4).toISOString();
  expect(clockTime(noon)).toBe("09:04");
  expect(day(noon).replace(",", "")).toBe("Monday 5 January 2026");
});

it("adds new log lines, keeps older pages, and puts a late expiry in its place", () => {
  const line = (id: number, minutes: number) => entry("gate", { id: String(id), at: at(minutes * MIN) });
  const ids = (log: LogEntry[]) => log.map((one) => one.id);
  const old = [line(9, 9), line(8, 8), line(7, 7), line(6, 6)];
  expect(ids(mergeLog(old, [line(10, 10), line(9, 9)], 2))).toEqual(["10", "9", "8", "7", "6"]);
  expect(ids(mergeLog(old, [line(9, 9), line(11, 8.5)], 2))).toEqual(["9", "11", "8", "7", "6"]);
  expect(ids(mergeLog(old, [line(20, 20), line(19, 19)], 2))).toEqual(["20", "19"]); // a gap between them
  expect(ids(mergeLog(old, [line(1, 1)], 2))).toEqual(["1"]);
  const [closed] = updateLog([entry("arrived", { card: card({ body: "All of it" }) })], card({ status: "dismissed" }));
  expect(closed.card).toMatchObject({ status: "dismissed", body: "All of it" });
  expect(mergeLog([closed], [entry("arrived", { card: card({}) })], 50)[0].card!.status).toBe("dismissed"); // an older reply
});
