import { expect, it } from "vitest";
import type { Card } from "../../shared/contract.ts";
import { ago, expiry, gateReason, isOpen, outcome, span, statusLabel } from "../src/format.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.parse("2026-01-15T12:00:00Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();
const card = (fields: Partial<Card>): Card => ({
  id: "1", kind: "info", text: "Hi", body: null, source: "test", urgency: "normal", options: [], confirm: false, status: "held",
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
  expect(isOpen(card({ status: "delivered", kind: "ask" }))).toBe(true); // a question still wants an answer
  expect(isOpen(card({ status: "expired", kind: "ask" }))).toBe(false);
});

it("leaves out what the status already says", () => {
  expect(gateReason(card({}))).toBe("no rule matched");
  expect(gateReason(card({ status: "delivered", gate_reason: "now: rule 2" }))).toBe("rule 2");
  expect(gateReason(card({ status: "expired" }))).toBe("held: no rule matched");
  expect(gateReason(card({ gate_reason: "held" }))).toBe("held");
});

it("says how each question ended", () => {
  const ask = { kind: "ask", options: ["Ship", "Wait"] } as const;
  const ended = (fields: Partial<Card>) => outcome(card({ ...ask, options: [...ask.options], ...fields }));
  expect(ended({ status: "answered", answer: 1, answered_via: "web" })).toBe("You answered: Wait");
  expect(ended({ status: "answered", answer: 0, answered_via: "glasses" })).toBe("Answered on the glasses: Ship");
  expect(ended({ status: "answered", answer: 7, answered_via: "web" })).toBe("You answered: unknown");
  expect(ended({ status: "expired" })).toBe("Expired without an answer");
  expect(ended({ status: "dismissed" })).toBe("Dismissed without an answer");
  expect(ended({ status: "dropped" })).toBe(statusLabel(card({ status: "dropped" })));
});
