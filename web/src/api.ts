import type { Card, DeepSeekUse, DeviceEvent, EventReply, Feature, Features, InfoBarData, LogEntry, RemotePress, ScreenCard, TimeStyle } from "../../shared/contract.ts";
import type { Connection } from "./connection.ts";

export interface ServerStatus {
  device: { last_seen_at: string | null; battery: number | null };
  counts: { queued: number; held: number; open_asks: number };
  now_last_hour: number;
  features: Features;
}

/** `status` is the HTTP status, or 0 when no usable answer came back. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TIMEOUT_MS = 20_000; // long enough for a sleeping server to wake

export class Api {
  readonly url: string;
  readonly #token: string;

  constructor(connection: Connection) {
    this.url = connection.url;
    this.#token = connection.token;
  }

  async #call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(this.url + path, {
        method,
        headers: {
          Authorization: `Bearer ${this.#token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ApiError(0, "The server did not answer.");
    }
    if (response.status === 204) return undefined as T;
    const data = await response.json().catch(() => null);
    if (response.ok && data !== null) return data as T;
    if (response.status === 401) throw new ApiError(401, "The server refused the token.");
    const reason = typeof data?.error === "string" ? data.error : `The server answered with an error (${response.status}).`;
    throw new ApiError(response.ok ? 0 : response.status, reason);
  }

  status() {
    return this.#call<ServerStatus>("GET", "/v1/status");
  }

  async cards(query: { questions?: boolean; limit?: number; before?: string } = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value));
    }
    return (await this.#call<{ cards: Card[] }>("GET", `/v1/cards?${params}`)).cards;
  }

  card(id: string) {
    return this.#call<Card>("GET", `/v1/cards/${encodeURIComponent(id)}`);
  }

  answer(id: string, option: number) {
    return this.#call<Card>("POST", `/v1/cards/${encodeURIComponent(id)}/answer`, { option });
  }

  dismiss(id: string) {
    return this.#call<Card>("POST", `/v1/cards/${encodeURIComponent(id)}/dismiss`);
  }

  async log(query: { limit: number; before?: string }) {
    const before = query.before ? `&before=${encodeURIComponent(query.before)}` : "";
    return (await this.#call<{ entries: LogEntry[] }>("GET", `/v1/log?limit=${query.limit}${before}`)).entries;
  }

  /** The next card for the glasses, or undefined after `wait` seconds without one. */
  async next(wait: number) {
    return (await this.#call<{ card: ScreenCard } | undefined>("GET", `/v1/device/next?wait=${wait}`))?.card;
  }

  event(event: DeviceEvent) {
    return this.#call<EventReply>("POST", "/v1/device/events", event);
  }

  /** The next one that waits, or null. */
  async glance(event_id: string, seen: string[]) {
    return (await this.#call<{ card: ScreenCard | null }>("POST", "/v1/device/glance", { event_id, seen })).card;
  }

  /** The time as this device shows it, the battery, what waits, and the menu. */
  infoBar() {
    return this.#call<InfoBarData>("POST", "/v1/device/info-bar", timeStyle());
  }

  /** The next press of the watch after this one, or null after `wait` seconds without one. */
  async remote(after: number, wait: number) {
    return (await this.#call<{ press: RemotePress | null }>("GET", `/v1/device/remote?after=${after}&wait=${wait}`)).press;
  }

  deepseek() {
    return this.#call<DeepSeekUse>("GET", "/v1/deepseek");
  }

  setFeature(feature: Feature, on: boolean) {
    return this.#call<Features>("PUT", "/v1/features", { feature, on });
  }
}

/** How this phone or computer shows the time. */
export function timeStyle(): TimeStyle {
  const { timeZone, hour12 } = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions();
  return { timezone: timeZone, hours24: !hour12 };
}

export function reason(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}
