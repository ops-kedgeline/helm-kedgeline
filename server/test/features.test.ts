import assert from "node:assert/strict";
import { test } from "node:test";
import { FEATURES } from "../../shared/contract.ts";
import { readFeatures } from "../src/store.ts";
import { setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const flip = (t: T, feature: string, on: boolean) => t.api("PUT", "/v1/features", { feature, on });
const now = async (t: T) => (await t.api("GET", "/v1/status")).body.features;

test("switches one feature, keeps the others, and writes it in the log once", async () => {
  const t = await setup();
  assert.deepEqual(await now(t), FEATURES);
  assert.deepEqual((await flip(t, "studio", false)).body, { ...FEATURES, studio: false });
  await flip(t, "studio", false); // already off
  assert.deepEqual((await flip(t, "agents", false)).body, { ...FEATURES, studio: false, agents: false });
  assert.deepEqual(await now(t), { ...FEATURES, studio: false, agents: false });
  assert.equal((await readFeatures(t.db)).agents, false, "what /mcp asks");
  await flip(t, "studio", true);
  const { entries } = (await t.api("GET", "/v1/log")).body;
  assert.deepEqual(entries.map((entry: { what: string; note: string }) => [entry.what, entry.note]), [
    ["feature", "studio on"], ["feature", "agents off"], ["feature", "studio off"],
  ]);
});

test("refuses what is not a switch, and the bridge's token", async () => {
  const t = await setup();
  for (const body of [{ feature: "sails", on: true }, { feature: "gate" }, { feature: "gate", on: "yes" }, { feature: "gate", on: true, more: 1 }])
    assert.equal((await t.api("PUT", "/v1/features", body)).status, 422, JSON.stringify(body));
  assert.equal((await t.device("PUT", "/v1/features", { feature: "gate", on: false })).status, 401);
  assert.deepEqual(await now(t), FEATURES);
});

test("webhooks that are off are refused, also from Drills, and work again after", async () => {
  const t = await setup();
  const hook = (await t.api("POST", "/v1/hooks", { name: "github" })).body;
  await flip(t, "webhooks", false);
  for (const path of [hook.path, `/v1/drill/hooks/${hook.id}`]) {
    const { status, body } = await t.api("POST", path, { text: "Hi" });
    assert.deepEqual([status, body.error], [403, "Webhooks are switched off in Helm."]);
  }
  assert.equal((await t.api("POST", `/hooks/${hook.id}/wrong`, {})).status, 404, "a stranger does not learn it");
  assert.deepEqual((await t.api("GET", "/v1/cards")).body.cards, []);
  assert.equal((await t.api("GET", "/v1/hooks")).body.hooks[0].last_used_at, null);
  await flip(t, "webhooks", true);
  assert.equal((await t.api("POST", hook.path, { text: "Hi" })).status, 202);
});

test("without the gate the built-in rules apply, and yours come back with it", async () => {
  const t = await setup();
  await t.gate({ rules: [{ source: "test", action: "drop" }], max_now_per_hour: 0 });
  await flip(t, "gate", false);
  assert.equal((await t.card()).gate_reason, "held: not urgent");
  assert.equal((await t.card({ text: "Fire", urgency: "high" })).status, "queued");
  await flip(t, "gate", true);
  assert.equal((await t.card({ text: "Other" })).gate_reason, "dropped: rule 1");
});
