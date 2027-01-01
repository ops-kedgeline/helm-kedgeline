import assert from "node:assert/strict";
import { test } from "node:test";
import { FEATURES } from "../../shared/contract.ts";
import { readFeatures } from "../src/turns.ts";
import { setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const flip = (t: T, feature: string, on: boolean) => t.api("PUT", "/v1/features", { feature, on });
const now = async (t: T) => (await t.api("GET", "/v1/status")).body.features;

test("switches one feature, keeps the others, and writes it in the log once", async () => {
  const t = await setup();
  assert.deepEqual(await now(t), FEATURES);
  assert.deepEqual((await flip(t, "clock", false)).body, { ...FEATURES, clock: false });
  await flip(t, "clock", false); // already off
  assert.deepEqual((await flip(t, "agents", false)).body, { ...FEATURES, clock: false, agents: false });
  assert.deepEqual(await now(t), { ...FEATURES, clock: false, agents: false });
  assert.equal((await readFeatures(t.db)).agents, false, "what /mcp asks");
  await flip(t, "clock", true);
  const { entries } = (await t.api("GET", "/v1/log")).body;
  assert.deepEqual(entries.map((entry: { what: string; note: string }) => [entry.what, entry.note]), [
    ["feature", "clock on"], ["feature", "agents off"], ["feature", "clock off"],
  ]);
});

test("refuses what is not a switch, and the glasses' token", async () => {
  const t = await setup();
  for (const body of [{ feature: "sails", on: true }, { feature: "agents" }, { feature: "agents", on: "yes" }, { feature: "agents", on: true, more: 1 }, { feature: "studio", on: true }])
    assert.equal((await t.api("PUT", "/v1/features", body)).status, 422, JSON.stringify(body));
  assert.equal((await t.device("PUT", "/v1/features", { feature: "agents", on: false })).status, 401);
  assert.deepEqual(await now(t), FEATURES);
});

test("a switch from before is forgotten, and the others keep their place", async () => {
  const t = await setup();
  await t.db.query("update state set features = $1", [JSON.stringify({ studio: false, webhooks: true, helper: true, taps: true, clock: false })]);
  assert.deepEqual(await now(t), { ...FEATURES, clock: false });
});
