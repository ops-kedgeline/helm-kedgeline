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
