import type { Login } from "../../shared/contract.ts";
import { FEATURES_KEY } from "./features.tsx";

export interface Connection {
  url: string;
  token: string;
}

const KEY = "helm.connection";

export function loadConnection(): Connection | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (typeof saved?.url === "string" && typeof saved?.token === "string") return saved;
  } catch {
    // Storage blocked or damaged: ask again.
  }
  return null;
}

export function saveConnection(connection: Connection) {
  try {
    localStorage.setItem(KEY, JSON.stringify(connection));
  } catch {
    // Storage blocked: works until the tab closes.
  }
}

export function clearConnection() {
  try {
    localStorage.removeItem(KEY);
    localStorage.removeItem(FEATURES_KEY);
  } catch {
    // Nothing was stored.
  }
}

/** Turns what was typed into an origin, or throws a plain sentence. */
export function serverUrl(input: string): string {
  const typed = input.trim();
  if (!typed) throw new Error("Enter the server address.");
  const local = /^(https?:\/\/)?(localhost|127\.0\.0\.1)(:|\/|$)/i.test(typed);
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `${local ? "http" : "https"}://${typed}`);
  } catch {
    throw new Error("That is not a web address.");
  }
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("Use an https address. Anything else would send the token unprotected.");
  }
  return url.origin;
}

/** Trades an email and password for a connection, or throws a plain sentence. */
export async function signIn(email: string, password: string): Promise<Connection> {
  if (!email.trim() || !password) throw new Error("Enter your email and password.");
  const response = await fetch(new URL("/api/login", location.origin), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (response?.status === 429) throw new Error("Too many tries. Wait an hour, then try again.");
  const data = (await response?.json().catch(() => null)) as (Partial<Login> & { error?: string }) | null | undefined;
  if (!response?.ok || !data?.token || !data.server) throw new Error(data?.error ?? "Signing in did not work. Try again.");
  return { url: data.server, token: data.token };
}
