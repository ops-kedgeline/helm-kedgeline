// One request to DeepSeek's cheapest model, and what it cost.
import { z } from "zod";
import type { Tokens } from "./usage.ts";

const DEEPSEEK = "https://api.deepseek.com";
const TIMEOUT_MS = 15_000;
const STATUS: Record<number, string> = { 401: "wrong DeepSeek key", 402: "no DeepSeek credit left" };

const Completion = z.object({
  usage: z.object({ prompt_tokens: z.number(), prompt_cache_hit_tokens: z.number().default(0), completion_tokens: z.number() }),
  choices: z.array(z.object({ finish_reason: z.string().nullable(), message: z.object({ content: z.string().nullable() }) })),
});

const Balance = z.object({ balance_infos: z.array(z.object({ currency: z.string(), total_balance: z.string() })).min(1) });

/** Its message is safe to log and to show. Those of other errors may quote what the wearer said. */
export class Failure extends Error {}
export const nameOf = (error: unknown) => (error instanceof Error ? error.name : "unknown error");
/** Why it failed, in words for the wearer, or "". */
export const whyOf = (error: unknown) => (error instanceof Failure ? error.message : nameOf(error) === "TimeoutError" ? "too slow" : "");

export function createDeepSeek({ key, addUsage, fetch }: { key: string; addUsage: (tokens: Tokens) => Promise<void>; fetch: typeof globalThis.fetch }) {
  async function call(path: string, body?: object): Promise<unknown> {
    const response = await fetch(DEEPSEEK + path, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${key}`, ...(body && { "content-type": "application/json" }) },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Failure(STATUS[response.status] ?? `DeepSeek error ${response.status}`);
    return response.json();
  }

  /** The model's answer. `instructions` should never change, so that DeepSeek can bill them as cached. */
  async function ask(instructions: string, question: object, more: { response_format?: { type: "json_object" } } = {}): Promise<string> {
    const { usage, choices } = Completion.parse(
      await call("/chat/completions", {
        model: "deepseek-flash",
        messages: [{ role: "system", content: instructions }, { role: "user", content: JSON.stringify(question) }], // as JSON, so that no text can pass for another part
        thinking: { type: "disabled" }, // on by default, and billed as output
        max_tokens: 160,
        temperature: 0,
        stream: false,
        ...more,
      }),
    );
    // Before looking at the answer: a useless one costs the same.
    await addUsage({ input: usage.prompt_tokens, cached: usage.prompt_cache_hit_tokens, output: usage.completion_tokens });
    if (choices[0]?.finish_reason !== "stop") throw new Failure("cut off");
    return choices[0].message.content ?? "";
  }

  /** Such as "4.98 USD", or null if DeepSeek doesn't say. */
  async function balance(): Promise<string | null> {
    try {
      const { balance_infos: all } = Balance.parse(await call("/user/balance"));
      const { total_balance, currency } = all.find((info) => info.currency === "USD") ?? all[0];
      return `${total_balance} ${currency}`;
    } catch {
      return null;
    }
  }
  return { ask, balance };
}
