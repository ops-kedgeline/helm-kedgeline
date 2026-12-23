// Talks to any model that offers the OpenAI "chat completions" format.

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
export type Message =
  | { role: "system" | "user"; content: string }
  // Kept exactly as received: some models need their own extra fields back
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[]; [extra: string]: unknown }
  | { role: "tool"; tool_call_id: string; content: string };
export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: object };
}
export interface Usage {
  input: number; // tokens, cached ones included
  cached: number;
  output: number;
  usd: number | null; // null = the price is not known
}
export interface Model {
  name: string;
  chat(messages: Message[], tools: ToolSpec[]): Promise<{ message: Extract<Message, { role: "assistant" }>; usage: Usage }>;
}

interface Settings {
  name: string;
  url: string; // up to and including /v1 or its equivalent
  key: string;
  model: string;
  extra?: object; // more fields for the request
  price?: { input: number; cached: number; output: number }; // dollars per million tokens
}

/**
 * "deepseek" uses DeepSeek itself (DEEPSEEK_API_KEY). "openrouter:<model>" uses
 * any model on OpenRouter (OPENROUTER_API_KEY). "custom" uses MODEL_URL,
 * MODEL_NAME and MODEL_KEY, for example a model on this PC.
 */
export function findModel(name: string, env: NodeJS.ProcessEnv = process.env): Model {
  const need = (key: string) => {
    if (!env[key]) throw new Error(`${key} is not set. Put it in agents/.env, which is never committed.`);
    return env[key];
  };
  if (name === "deepseek") {
    return connect({
      name,
      url: "https://api.deepseek.com",
      key: need("DEEPSEEK_API_KEY"),
      model: "deepseek-flash",
      extra: { thinking: { type: env.THINKING === "1" ? "enabled" : "disabled" } },
      // Peak prices on 2026-12-23, so a real bill is this or half of it
      price: { input: 0.3, cached: 0.006, output: 1.2 },
    });
  }
  if (name.startsWith("openrouter:")) {
    return connect({ name, url: "https://openrouter.ai/api/v1", key: need("OPENROUTER_API_KEY"), model: name.slice("openrouter:".length) });
  }
  if (name === "custom") return connect({ name, url: need("MODEL_URL"), key: env.MODEL_KEY ?? "none", model: need("MODEL_NAME") });
  throw new Error(`Unknown model "${name}". Use deepseek, openrouter:<model> or custom.`);
}

const TRIES = 4;
const TIMEOUT_MS = 120_000;

export function connect({ name, url, key, model, extra, price }: Settings, pauseMs = 1000): Model {
  return {
    name,
    async chat(messages, tools) {
      const body = JSON.stringify({ model, messages, ...(tools.length > 0 && { tools }), ...extra });
      const reply = await post(`${url.replace(/\/+$/, "")}/chat/completions`, key, body, pauseMs);
      const message = reply.choices?.[0]?.message;
      if (!message) throw new Error(`${name} sent a reply without a message.`);
      const used = reply.usage ?? {};
      const input = used.prompt_tokens ?? 0;
      const output = used.completion_tokens ?? 0;
      const cached = used.prompt_tokens_details?.cached_tokens ?? used.prompt_cache_hit_tokens ?? 0;
      const usd = typeof used.cost === "number" ? used.cost : price ? ((input - cached) * price.input + cached * price.cached + output * price.output) / 1e6 : null;
      return { message: { ...message, role: "assistant" }, usage: { input, cached, output, usd } };
    },
  };
}

/** Tries again after network trouble, "too many requests" and server errors. */
async function post(url: string, key: string, body: string, pauseMs: number): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    let problem: string;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = await response.text();
      if (response.ok) return JSON.parse(text);
      problem = `${response.status} ${text.slice(0, 300).replaceAll(key, "[key]")}`;
      if (response.status !== 429 && response.status < 500) throw Object.assign(new Error(`The model refused the request: ${problem}`), { final: true });
    } catch (error) {
      if ((error as { final?: boolean }).final) throw error;
      problem = String((error as Error).message);
    }
    if (attempt === TRIES) throw new Error(`The model could not be reached: ${problem}`);
    await new Promise((done) => setTimeout(done, pauseMs * 2 ** (attempt - 1)));
  }
}
