import type { Card, Controls, DeviceEvent, EventReply, Feature, Features, Helper, LogEntry, Photo, RemotePress, ScreenCard, Status, Urgency, InfoBarData, InfoBarSettings } from "../../shared/contract.ts";
import type { Connection } from "./connection.ts";

export interface ServerStatus {
  device: { last_seen_at: string | null; battery: number | null };
  counts: { queued: number; held: number; open_asks: number };
  now_last_hour: number;
  features: Features;
  controls: Controls; // what counts now
  off_in_s: number | null; // null = it does not turn itself off
}

/** With options it is a question. */
export interface NewCard {
  text: string;
  source: string;
  urgency: Urgency;
  options?: string[];
  idempotency_key: string;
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

  /** Someone is using the web app, so the server should stay on. */
  active() {
    return this.#call<Pick<ServerStatus, "off_in_s">>("POST", "/v1/active");
  }

  status() {
    return this.#call<ServerStatus>("GET", "/v1/status");
  }

  async cards(query: { status?: Status; questions?: boolean; limit?: number; before?: string } = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value));
    }
    return (await this.#call<{ cards: Card[] }>("GET", `/v1/cards?${params}`)).cards;
  }

  card(id: string) {
    return this.#call<Card>("GET", `/v1/cards/${encodeURIComponent(id)}`);
  }

  createCard(card: NewCard) {
    return this.#call<Card>("POST", "/v1/cards", card);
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

  photo(id: string) {
    return this.#call<Photo>("GET", `/v1/photos/${encodeURIComponent(id)}`);
  }

  deletePhoto(id: string) {
    return this.#call<void>("DELETE", `/v1/photos/${encodeURIComponent(id)}`);
  }

  /** The next card for the glasses, or undefined after `wait` seconds without one. */
  async drillNext(wait: number) {
    return (await this.#call<{ card: ScreenCard } | undefined>("GET", `/v1/drill/next?wait=${wait}`))?.card;
  }

  drillEvent(event: DeviceEvent) {
    return this.#call<EventReply>("POST", "/v1/drill/events", event);
  }

  /** The next one that waits, or null. */
  async drillGlance(event_id: string, seen: string[]) {
    return (await this.#call<{ card: ScreenCard | null }>("POST", "/v1/drill/glance", { event_id, seen })).card;
  }

  /** What a press on the dark glasses shows. */
  drillInfoBar() {
    return this.#call<InfoBarData>("POST", "/v1/drill/info-bar", {});
  }

  /** The next press of a remote after this one, or null after `wait` seconds without one. */
  async drillRemote(after: number, wait: number) {
    return (await this.#call<{ press: RemotePress | null }>("GET", `/v1/drill/remote?after=${after}&wait=${wait}`)).press;
  }

  /** What Helm's own agent has used. */
  helper() {
    return this.#call<Helper>("GET", "/v1/helper");
  }

  setFeature(feature: Feature, on: boolean) {
    return this.#call<Features>("PUT", "/v1/features", { feature, on });
  }

  saveInfoBar(settings: InfoBarSettings) {
    return this.#call<InfoBarSettings>("PUT", "/v1/info-bar", settings);
  }
}

export function reason(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}
