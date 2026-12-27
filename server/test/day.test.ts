// One made-up day of cards, questions and button presses, 07:00 to 23:00. This
// test checks what the server does with it. tests/test_battery_day.py then plays
// the same day on the glasses and adds up what it costs them.
// After a wanted change: UPDATE_DAY=1 node --test test/day.test.ts
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { MINUTE, setup } from "./helper.ts";

const FILE = new URL("../../shared/fixtures/day.json", import.meta.url);
const START = "2026-01-15T07:00:00Z";
const NEWS = ["Build 42 passed", "Ana replied in #design", "PR 12 merged", "Invoice 881 was paid", "Rain from 4pm", "New signup: Kim", "Backup finished in 4m 12s", "Tests are green again"];
const URGENT = ["Site is down: 502 from checkout", "Build failed on main", "Meeting moved to 3pm, room 4", "Card payment was refused"];
const ASKS = [
  { question: "Ship build 42?", options: ["Ship", "Wait"], confirm: true },
  { question: "Reply to Ana: yes to Friday?", options: ["Yes", "No", "Later"] },
  { question: "Retry the failed test?", options: ["Retry", "Skip"] },
  { question: "Delete 14 old branches?", options: ["Delete", "Keep"], confirm: true },
];

/** Something every so many minutes, starting at `from`. */
const every = (minutes: number, from: number, make: (n: number) => object) =>
  Array.from({ length: Math.ceil((960 - from) / minutes) }, (_, n) => ({ at: from + n * minutes, ...make(n) }));

const plan = [
  ...every(7, 3, (n) => ({ do: "card", text: NEWS[n % NEWS.length], urgency: "normal", source: "ci" })),
  ...every(110, 40, (n) => ({ do: "card", text: URGENT[n % URGENT.length], urgency: "high", source: "monitor" })),
  ...every(65, 25, (n) => ({ do: "ask", ...ASKS[n % ASKS.length], source: "agent", wearer: ["long", "long", "single, long", "long", "nothing"][n % 5] })),
  ...every(45, 32, () => ({ do: "glance" })),
].sort((a, b) => a.at - b.at) as any[];

test("a day of cards: most wait, few light the glasses", async () => {
  const t = await setup(START);
  await t.gate({ quiet: { start: "22:00", end: "07:00", timezone: "UTC" } });
  let now = 0;
  const lights: object[] = []; // everything that reaches the glasses, in order
  for (const { at, do: what, wearer, ...fields } of plan) {
    t.pass((at - now) * MINUTE);
    now = at;
    if (what === "glance") {
      // Goes through everything that waits
      const cards = [], seen: string[] = [];
      for (let news = await t.glance(undefined, seen); news.kind === "card"; news = await t.glance(undefined, seen)) {
        const { id, kind, text, options, confirm } = news.card;
        cards.push({ kind, text, options, confirm });
        if (kind === "ask") {
          seen.push(id);
          await t.event({ type: "later", card_id: id });
        }
      }
      lights.push({ at, why: "glance", cards });
      continue;
    }
    const made = what === "ask" ? await t.ask(fields) : await t.card(fields);
    if (made.status !== "queued") continue;
    const sent = (await t.next())!;
    assert.equal(sent.id, made.id);
    await t.event({ type: "delivered", card_id: sent.id });
    if (what === "ask") await t.event(wearer === "nothing" ? { type: "timeout", card_id: sent.id } : { type: "answer", card_id: sent.id, option: wearer === "long" ? 0 : 1 });
    const { kind, text, options, confirm } = sent;
    lights.push({ at, why: "sent", cards: [{ kind, text, options, confirm }], wearer: wearer ?? "nothing" });
  }
  const day = { sent_by_services: plan.filter((p) => p.do !== "glance").length, lights };
  const json = JSON.stringify(day, null, 1) + "\n";
  if (process.env.UPDATE_DAY) writeFileSync(FILE, json);
  assert.deepEqual(day, JSON.parse(readFileSync(FILE, "utf8")), "the server now treats the day differently");
});
