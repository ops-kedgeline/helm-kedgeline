import { isQuestion } from "../../shared/contract.ts";
import { runAgent } from "../src/agent.ts";
import type { Model } from "../src/model.ts";
import { problems, SYSTEM, type Outcome, type Situation } from "./situations.ts";
import { createWorld } from "./world.ts";

export interface Score {
  id: string;
  problems: string[]; // empty = passed
  seconds: number;
  outcome: Outcome;
}

/** Puts a model in one situation and says what it did wrong. */
export async function score(model: Model, situation: Situation): Promise<Score> {
  const world = await createWorld(situation.wearer ?? { does: "nothing" }, situation.cardStatus);
  const started = performance.now();
  try {
    const run = await runAgent({ model, system: SYSTEM, task: situation.task, tools: [...world.tools, ...(situation.tools?.() ?? [])] });
    const outcome: Outcome = {
      ...run,
      cards: world.cards.filter((c) => !isQuestion(c)),
      asks: world.cards.filter(isQuestion),
      used: (tool) => run.calls.filter((c) => c.tool === tool && !c.failed),
    };
    return { id: situation.id, problems: problems(situation, outcome), seconds: (performance.now() - started) / 1000, outcome };
  } finally {
    await world.close();
  }
}
