import assert from "node:assert/strict";
import { test } from "node:test";
import { runAgent, type Tool } from "../src/agent.ts";
import { findModel } from "../src/model.ts";
import { fakeModel, type Turn } from "./fake-model.ts";

const add: Tool = { name: "add", description: "Add", parameters: { type: "object" }, run: ({ a, b }) => String(a + b) };
const broken: Tool = { name: "broken", description: "Fails", parameters: { type: "object" }, run: () => { throw new Error("no paper"); } };

async function run(script: Turn[], options: { faults?: number[]; maxTurns?: number } = {}) {
  const fake = await fakeModel(script, options.faults);
  try {
    return { ...(await runAgent({ model: fake.model, system: "S", task: "T", tools: [add, broken], maxTurns: options.maxTurns })), requests: fake.requests };
  } finally {
    fake.stop();
  }
}

test("runs tools in order and gives the results back", async () => {
  const r = await run([[["add", { a: 1, b: 2 }], ["add", { a: 3, b: 4 }]], "Sums done."]);
  assert.deepEqual(r.calls.map((c) => c.result), ["3", "7"]);
  assert.equal(r.final, "Sums done.");
  const [first, second] = r.requests;
  assert.equal(first.path, "/v1/chat/completions");
  assert.equal(first.tools[0].function.name, "add");
  assert.deepEqual(second.messages.map((m: any) => m.role), ["system", "user", "assistant", "tool", "tool"]);
  assert.equal(second.messages[2].reasoning_content, "hm", "extra fields go back unchanged");
  assert.deepEqual(second.messages.slice(3).map((m: any) => m.tool_call_id), second.messages[2].tool_calls.map((c: any) => c.id));
});

test("a failing or unknown tool is reported to the model, not thrown", async () => {
  const r = await run([[["broken", {}], ["nothing", {}]], "Gave up."]);
  assert.deepEqual(r.calls.map((c) => [c.failed, c.result]), [[true, "Error: no paper"], [true, "Error: There is no tool called nothing."]]);
  assert.equal(r.final, "Gave up.");
});

test("stops a model that never stops", async () => {
  const r = await run(Array(20).fill([["add", { a: 1, b: 1 }]]), { maxTurns: 3 });
  assert.equal(r.turns, 3);
  assert.equal(r.stopped, true);
});

test("adds up tokens and cost, with cached tokens at their own price", async () => {
  const r = await run([[["add", { a: 1, b: 1 }]], "Done."]);
  assert.deepEqual({ ...r.usage, usd: undefined }, { input: 2000, cached: 800, output: 200, usd: undefined });
  assert.ok(Math.abs(r.usage.usd! - (1200 * 1 + 800 * 0.1 + 200 * 10) / 1e6) < 1e-12);
});

test("tries again after trouble, but not after a refusal, and never shows the key", async () => {
  assert.equal((await run(["Hi."], { faults: [429, 503, 0] })).final, "Hi.");
  await assert.rejects(run(["Hi."], { faults: [401, 401] }), (error: Error) => error.message.includes("401") && !error.message.includes("secret-key"));
  await assert.rejects(run(["Hi."], { faults: [500, 500, 500, 500] }), /could not be reached: 500/);
});

test("says which key is missing", () => {
  assert.throws(() => findModel("deepseek", {}), /DEEPSEEK_API_KEY/);
  assert.throws(() => findModel("openrouter:some/model", {}), /OPENROUTER_API_KEY/);
  assert.throws(() => findModel("gpt", {}), /Unknown model/);
});
