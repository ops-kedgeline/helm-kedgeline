// A thin client of the Helm HTTP API.
import type { Card, Message, Photo, Todo, Urgency } from "../../shared/contract.ts";

export interface NewCard {
  text: string;
  source: string;
  body?: string;
  urgency?: Urgency;
  dedupe_key?: string;
  ttl_s?: number;
}

export interface NewAsk {
  question: string;
  options: string[];
  source: string;
  body?: string;
  urgency?: Urgency;
  confirm?: boolean;
  ttl_s?: number;
  idempotency_key?: string;
}

export interface HelmStatus {
  device: { last_seen_at: string | null; battery: number | null };
  counts: { queued: number; held: number; open_asks: number };
  now_last_hour: number;
}

export interface HelmClient {
  createCard(card: NewCard, signal?: AbortSignal): Promise<Card>;
  createAsk(ask: NewAsk, signal?: AbortSignal): Promise<Card>;
  /** `wait` (0 to 25 seconds) holds the request until an ask is closed. */
  getCard(id: string, wait?: number, signal?: AbortSignal): Promise<Card>;
  getStatus(signal?: AbortSignal): Promise<HelmStatus>;
  /** The newest photo. 404 when there is none. */
  getPhoto(signal?: AbortSignal): Promise<Photo>;
  /** What the wearer said next, waiting up to 25 seconds for it. Each message is given out once. */
  nextMessage(wait: number, signal?: AbortSignal): Promise<{ message: Message | null }>;
  /** The to-do list, after this change if there is one. */
  todos(change?: { add?: string[]; remove?: string[] }, signal?: AbortSignal): Promise<{ todos: Todo[] }>;
}

/** `status` is the HTTP status, or 0 when no usable reply came back. Messages never hold the token. */
export class HelmError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HelmError";
    this.status = status;
  }
  /** True when the same request may work a moment later. */
  get temporary(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

const REPLY_TIMEOUT_MS = 10_000;

export function createHelmClient(config: { baseUrl: string; token: string }): HelmClient {
  const { token } = config;
  // Checked here because fetch would quote a malformed token in its own error.
  if (!/^[\x21-\x7e]+$/.test(token)) throw new Error("The Helm API token is empty or has characters that are not allowed.");
  if (!/^https?:\/\//.test(config.baseUrl) || !URL.canParse(config.baseUrl)) {
    throw new Error("The Helm API URL must start with http:// or https://.");
  }
  const baseUrl = config.baseUrl.replace(/\/+$/, "");

  async function call<T>(method: string, path: string, options: { body?: object; wait?: number; signal?: AbortSignal } = {}): Promise<T> {
    const { body, wait = 0, signal } = options;
    const timeout = AbortSignal.timeout(wait * 1000 + REPLY_TIMEOUT_MS);
    let response: Response;
    let text: string;
    try {
      response = await fetch(baseUrl + path, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body && { "content-type": "application/json" }) },
        body: body && JSON.stringify(body),
        redirect: "manual", // following one could turn a POST into a GET
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      text = await response.text();
    } catch (error) {
      signal?.throwIfAborted();
      const code = (error as { cause?: { code?: string } }).cause?.code;
      throw new HelmError(0, timeout.aborted ? "The Helm server did not reply in time." : `Could not reach the Helm server${code ? ` (${code})` : ""}.`);
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      // Handled below: a reply that is not JSON did not come from the Helm API.
    }
    if (response.ok && json !== undefined) return json as T;
    if (response.status === 401) throw new HelmError(401, "The Helm server refused the API token. Whoever set up this MCP server needs to check it.");
    const reason = (json as { error?: unknown } | null | undefined)?.error;
    if (typeof reason === "string") throw new HelmError(response.status, reason.replaceAll(token, "[token]"));
    throw new HelmError(response.status, `The Helm server gave an unexpected reply (HTTP ${response.status}). The API URL may be wrong.`);
  }

  return {
    createCard: (card, signal) => call("POST", "/v1/cards", { body: card, signal }),
    createAsk: (ask, signal) => call("POST", "/v1/asks", { body: ask, signal }),
    getCard: async (id, wait = 0, signal) => {
      // Keeps "", ".." and "a/b" from reaching a different route.
      if (!/^[\w-]+$/.test(id)) throw new HelmError(404, "That is not a valid card id.");
      return call("GET", `/v1/cards/${id}${wait > 0 ? `?wait=${wait}` : ""}`, { wait, signal });
    },
    getStatus: (signal) => call("GET", "/v1/status", { signal }),
    getPhoto: (signal) => call("GET", "/v1/photos/latest", { signal }),
    nextMessage: (wait, signal) => call("GET", `/v1/messages/next?wait=${wait}`, { wait, signal }),
    todos: (change, signal) => call(change ? "POST" : "GET", "/v1/todos", { body: change, signal }),
  };
}
