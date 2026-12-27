// Random calls from agents, the web app and the glasses, in any order and with
// retries. After each step a few simple rules must hold. When one breaks,
// fast-check looks for the shortest sequence that breaks it and prints that.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import type { Card } from "../../shared/contract.ts";
import { HOUR, MINUTE, SECOND, setup } from "./helper.ts";

const CAP = 3;
const urgency = fc.constantFrom("low", "normal", "high");
const source = fc.constantFrom("github", "deploy", "chat");
const pick = fc.nat({ max: 30 }); // which earlier card or event, counted from the newest
const maybe = <T>(value: fc.Arbitrary<T>) => fc.option(value, { nil: undefined });

const step = fc.oneof(
  { weight: 3, arbitrary: fc.record({ do: fc.constant("card"), urgency, source, dedupe_key: maybe(fc.constantFrom("a", "b")), ttl_s: maybe(fc.constantFrom(5, 900)) }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant("ask"), urgency, source, idempotency_key: maybe(fc.constantFrom("k1", "k2")), ttl_s: maybe(fc.constantFrom(5, 900)) }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant("show") }) }, // what the bridge does: next, then delivered
  { weight: 6, arbitrary: fc.record({ do: fc.constant("event"), type: fc.constantFrom("delivered", "answer", "later", "timeout"), pick, option: fc.nat({ max: 2 }) }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("event again"), pick }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("glance") }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("glance again"), pick }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("web answer"), pick, option: fc.nat({ max: 1 }) }) },
  { weight: 1, arbitrary: fc.record({ do: fc.constant("dismiss"), pick }) },
  { weight: 2, arbitrary: fc.record({ do: fc.constant("wait"), ms: fc.constantFrom(SECOND, 6 * SECOND, 16 * MINUTE, HOUR) }) },
  {
    weight: 1,
    arbitrary: fc.record({
      do: fc.constant("gate"),
      rules: fc.array(fc.record({ source: maybe(source), action: fc.constantFrom("now", "hold", "drop") }), { maxLength: 2 }),
      quiet: fc.constantFrom(null, { start: "13:00", end: "15:00", timezone: "UTC" }),
    }),
  },
) as fc.Arbitrary<any>;

const open = (card: Card) => card.status === "queued" || card.status === "held" || (card.kind === "ask" && card.status === "delivered");
const seen = { answers: 0, looks: 0, refusedByCap: 0, repeats: 0 };

async function play(steps: any[]) {
  const t = await setup();
  await t.gate({ max_now_per_hour: CAP });
  let now = 0;
  let before = new Map<string, Card>();
  const events: any[] = [];
  const glances: { id: string; reply: unknown }[] = [];
  const letThrough: number[] = []; // when the gate sent a card that counts toward the cap
  const cards = () => [...before.values()];
  const chosen = (n: number) => cards()[n % before.size];

  for (const s of steps) {
    const { do: what, pick: n, ...fields } = s;
    let answering: string | undefined; // the only card that may become answered in this step
    let created: Card | undefined;

    if (what === "card") created = await t.card(fields);
    else if (what === "ask") created = await t.ask(fields);
    else if (what === "wait") t.pass(s.ms), (now += s.ms);
    else if (what === "gate") await t.gate({ rules: s.rules, quiet: s.quiet, max_now_per_hour: CAP });
    else if (what === "show") {
      const card = await t.next();
      const queued = (await t.api("GET", "/v1/cards?status=queued&limit=100")).body.cards as Card[];
      assert.equal(card?.status, queued.length > 0 ? "queued" : undefined, "the bridge gets a queued card if there is one");
      if (queued.some((c) => c.kind === "ask")) assert.equal(card!.kind, "ask", "questions come first");
      if (card) {
        const event = { event_id: `show-${events.length}`, type: "delivered", card_id: card.id };
        events.push(event);
        assert.equal((await t.event(event)).status, 200);
      }
    } else if (what === "event" && before.size > 0) {
      const card = chosen(n);
      const event = { event_id: `event-${events.length}`, type: s.type, card_id: card.id, ...(s.type === "answer" && { option: s.option }) };
      if (s.type === "answer") answering = card.id;
      const { status } = await t.event(event);
      assert.ok(status === 200 || status === 422, `event gave ${status}`);
      if (status === 200) events.push(event);
    } else if (what === "event again" && events.length > 0) {
      assert.equal((await t.event(events[n % events.length])).status, 200);
      seen.repeats++;
    } else if (what === "glance") {
      const id = `glance-${glances.length}`;
      const reply = await t.glance(id);
      glances.push({ id, reply });
      if (reply.kind === "card" && reply.card.kind === "info") seen.looks++;
      const waiting = cards().filter((c) => c.status === "held" || (c.kind === "ask" && c.status === "delivered"));
      if (reply.kind === "card") assert.ok(reply.card.kind === "ask" || !waiting.some((c) => c.kind === "ask" && c.expires_at === null), "questions come first");
      if (reply.kind === "empty") assert.ok(waiting.every((c) => c.expires_at !== null), "news was kept from the wearer");
    } else if (what === "glance again" && glances.length > 0) {
      const earlier = glances[n % glances.length];
      assert.deepEqual(await t.glance(earlier.id), earlier.reply, "a retried glance gets the same reply");
    } else if (what === "web answer" && before.size > 0) {
      answering = chosen(n).id;
      const { status } = await t.api("POST", `/v1/cards/${answering}/answer`, { option: s.option });
      assert.ok([200, 409, 422].includes(status), `answer gave ${status}`);
    } else if (what === "dismiss" && before.size > 0) {
      const { status } = await t.api("POST", `/v1/cards/${chosen(n).id}/dismiss`);
      assert.ok([200, 409].includes(status), `dismiss gave ${status}`);
    }

    const after = new Map(((await t.api("GET", "/v1/cards?limit=100")).body.cards as Card[]).map((c) => [c.id, c]));
    for (const id of before.keys()) assert.ok(after.has(id), "cards are never deleted");
    for (const card of after.values()) {
      const old = before.get(card.id);
      if (card.kind === "ask") assert.notEqual(card.status, "dropped", "questions are never dropped");
      if (card.status === "answered") assert.ok(card.kind === "ask" && card.options[card.answer!] !== undefined && card.answered_via);
      else assert.equal(card.answer, null, "an answer needs the status answered");
      if (card.status === "answered" && old?.status !== "answered") {
        assert.equal(card.id, answering, "only an answer makes a card answered");
        assert.ok(old && open(old), "a closed question stays closed");
        assert.equal(card.answer, s.option);
        seen.answers++;
      }
      if (old && old.kind === "ask" && !open(old)) {
        // A question that expired unanswered may still be put away in the inbox
        const allowed = what === "dismiss" && old.status !== "answered" ? { ...old, status: card.status } : old;
        assert.deepEqual(card, allowed, "a closed question does not change");
      }
      if (open(card) && card.expires_at) assert.ok(Date.parse(card.expires_at) > Date.parse("2026-01-15T12:00:00Z") + now, "still open after it expired");
    }
    if (created && !before.has(created.id)) {
      const urgentAsk = created.kind === "ask" && created.urgency === "high";
      const recent = letThrough.filter((at) => at > now - HOUR).length;
      if (created.status === "queued" && !urgentAsk) assert.ok(recent < CAP, "more cards an hour than the cap allows");
      if (created.gate_reason.startsWith("held: already")) seen.refusedByCap++;
      if (created.status === "queued") letThrough.push(now);
    }
    before = after;
  }
}

test("no order of calls breaks the rules", { timeout: 120_000 }, async () => {
  await fc.assert(fc.asyncProperty(fc.array(step, { minLength: 10, maxLength: 40 }), play), {
    numRuns: Number(process.env.RANDOM_RUNS ?? 200),
    seed: process.env.RANDOM_SEED ? Number(process.env.RANDOM_SEED) : 20261223, // the same every time, so a failure can be repeated
  });
  // Guards against a test that passes because nothing happened
  assert.ok(seen.answers > 20 && seen.looks > 20 && seen.refusedByCap > 20 && seen.repeats > 20, JSON.stringify(seen));
});
