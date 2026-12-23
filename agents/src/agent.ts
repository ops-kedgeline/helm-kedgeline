// The whole agent: ask the model, run the tools it calls, repeat until it stops.
import type { Message, Model, ToolSpec, Usage } from "./model.ts";

export interface Tool {
  name: string;
  description: string;
  parameters: object; // JSON schema
  run(input: any): Promise<string> | string; // an error it throws goes back to the model
}

export interface Call {
  tool: string;
  input: any;
  result: string;
  failed: boolean;
}

export interface Run {
  final: string; // the model's last words
  calls: Call[]; // in order
  turns: number;
  usage: Usage;
  stopped: boolean; // it reached maxTurns and was cut off
}

export async function runAgent(options: { model: Model; system: string; task: string; tools: Tool[]; maxTurns?: number }): Promise<Run> {
  const { model, system, task, tools, maxTurns = 10 } = options;
  const specs: ToolSpec[] = tools.map(({ name, description, parameters }) => ({ type: "function", function: { name, description, parameters } }));
  const messages: Message[] = [{ role: "system", content: system }, { role: "user", content: task }];
  const run: Run = { final: "", calls: [], turns: 0, usage: { input: 0, cached: 0, output: 0, usd: 0 }, stopped: false };

  while (run.turns < maxTurns) {
    const { message, usage } = await model.chat(messages, specs);
    run.turns++;
    run.usage.input += usage.input;
    run.usage.cached += usage.cached;
    run.usage.output += usage.output;
    run.usage.usd = usage.usd === null || run.usage.usd === null ? null : run.usage.usd + usage.usd;
    messages.push(message);
    run.final = message.content ?? "";
    if (!message.tool_calls?.length) return run;

    // One after another, in the model's order: a later call may rely on an earlier one
    for (const call of message.tool_calls) {
      const done = await use(tools, call.function.name, call.function.arguments);
      run.calls.push(done);
      messages.push({ role: "tool", tool_call_id: call.id, content: done.result });
    }
  }
  run.stopped = true;
  return run;
}

async function use(tools: Tool[], name: string, json: string): Promise<Call> {
  let input: any = json;
  try {
    input = JSON.parse(json || "{}");
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error(`There is no tool called ${name}.`);
    return { tool: name, input, result: await tool.run(input), failed: false };
  } catch (error) {
    return { tool: name, input, result: `Error: ${(error as Error).message}`, failed: true };
  }
}
