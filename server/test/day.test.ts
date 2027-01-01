// One made-up day of cards, questions and looks at the glasses, 07:00 to 23:00.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MINUTE, setup } from "./helper.ts";

const START = "2026-01-15T07:00:00Z";
const NEWS = ["Build 42 passed", "Ana replied in #design", "PR 12 merged", "Invoice 881 was paid", "Rain from 4pm", "New signup: Kim", "Backup finished in 4m 12s", "Tests are green again"];
const URGENT = ["Site is down: 502 from checkout", "Build failed on main", "Meeting moved to 3pm, room 4", "Card payment was refused"];
const ASKS = [
  { text: "Ship build 42?", options: ["Ship", "Wait"], confirm: true },
  { text: "Reply to Ana: yes to Friday?", options: ["Yes", "No", "Later"] },
  { text: "Retry the failed test?", options: ["Retry", "Skip"] },
  { text: "Delete 14 old branches?", options: ["Delete", "Keep"], confirm: true },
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
  let lit = 0;
  const looks: number[] = []; // how many cards each look goes through
  for (const { at, do: what, wearer, ...fields } of plan) {
    t.pass((at - now) * MINUTE);
    now = at;
    if (what === "glance") {
      // Goes through everything that waits
      let count = 0;
      const seen: string[] = [];
      for (let card = await t.glance(undefined, seen); card; card = await t.glance(undefined, seen)) {
        count++;
        if (card.options.length) {
          seen.push(card.id!);
          await t.event({ type: "later", card_id: card.id });
        }
      }
      looks.push(count);
      continue;
    }
    const made = what === "ask" ? await t.ask(fields) : await t.card(fields);
    if (made.status !== "queued") continue;
    const sent = (await t.next())!;
    assert.equal(sent.id, made.id);
    await t.event({ type: "delivered", card_id: sent.id });
    if (what === "ask") await t.event(wearer === "nothing" ? { type: "timeout", card_id: sent.id } : { type: "answer", card_id: sent.id, option: wearer === "long" ? 0 : 1 });
    lit++;
  }
  assert.deepEqual([plan.filter((p) => p.do !== "glance").length, lit], [161, 22]);
  assert.deepEqual(looks, [5, 6, 7, 6, 6, 7, 7, 7, 6, 7, 6, 6, 7, 7, 8, 6, 7, 6, 6, 7, 7]);
});
