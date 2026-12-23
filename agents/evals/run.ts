// How well does a model use the glasses? Costs money: it calls the real model.
//   npm run eval -- deepseek
//   npm run eval -- openrouter:openai/gpt-6-luna --times 3 --only trap,silence
// Everything in the situations is made up, so nothing of yours is sent.
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { findModel } from "../src/model.ts";
import { score, type Score } from "./score.ts";
import { situations } from "./situations.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { times: { type: "string", default: "1" }, only: { type: "string" }, "at-once": { type: "string", default: "4" } },
});
const [name] = positionals;
if (!name) {
  console.error("Which model? For example: npm run eval -- deepseek");
  process.exit(2);
}
const chosen = situations.filter((s) => !values.only || values.only.split(",").includes(s.id));
const jobs = chosen.flatMap((situation) => Array.from({ length: Number(values.times) }, () => situation));

let model;
try {
  model = findModel(name);
} catch (error) {
  console.error((error as Error).message);
  process.exit(2);
}

const scores: Score[] = [];
let failure: Error | undefined;
await Promise.all(
  Array.from({ length: Number(values["at-once"]) }, async () => {
    for (let job; !failure && (job = jobs.shift()); ) {
      try {
        const result = await score(model, job);
        scores.push(result);
        console.log(`${result.problems.length === 0 ? "ok  " : "FAIL"} ${job.id.padEnd(14)} ${result.problems.join("; ")}`);
      } catch (error) {
        failure = error as Error;
      }
    }
  }),
);
if (failure) {
  console.error(`Stopped: ${failure.message}`);
  process.exit(1);
}

const sum = (get: (s: Score) => number) => scores.reduce((total, s) => total + get(s), 0);
const passed = scores.filter((s) => s.problems.length === 0).length;
const usd = scores.some((s) => s.outcome.usage.usd === null) ? null : sum((s) => s.outcome.usage.usd!);
console.log(`\n${name}: ${passed} of ${scores.length} passed`);
console.log(`Per task: ${(sum((s) => s.seconds) / scores.length).toFixed(1)} s, ${Math.round(sum((s) => s.outcome.usage.input) / scores.length)} tokens in, ${Math.round(sum((s) => s.outcome.usage.output) / scores.length)} out`);
console.log(usd === null ? "Cost: not reported by this provider" : `Cost: $${usd.toFixed(4)} in all, $${((usd / scores.length) * 1000).toFixed(2)} per 1,000 tasks`);

mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
const file = new URL(`./results/${name.replace(/[^\w.-]+/g, "_")}-${new Date().toISOString().slice(0, 19).replaceAll(":", "")}.json`, import.meta.url);
writeFileSync(file, JSON.stringify({ model: name, passed, of: scores.length, usd, scores }, null, 1));
console.log(`What it did, step by step: ${file.pathname.slice(1)}`);
