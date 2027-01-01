import type { Login } from "./icloud.ts";

export interface Config {
  apiToken: string;
  deviceToken: string;
  remoteToken?: string; // for a watch, which can only press. No remote without it
  webOrigins: string[];
  deepseekKey?: string; // for Helm's own agent, which is off without it
  tavilyKey?: string; // for the web search, which needs both keys
  icloud?: Login; // for the calendar, the same
}

type Env = Record<string, string | undefined>;

/** Reads the settings, or throws a plain sentence saying what is wrong. */
export function loadConfig(env: Env): Config & { dev: boolean; port: number; backupUrl: string | undefined; idleOffMinutes: number | undefined } {
  const dev = env.HELM_DEV === "1";
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be a number from 0 to 65535.");

  const idleOffMinutes = env.HELM_IDLE_OFF_MIN ? Number(env.HELM_IDLE_OFF_MIN) : undefined;
  if (idleOffMinutes !== undefined && !(idleOffMinutes > 0 && idleOffMinutes <= 10_000)) {
    throw new Error("HELM_IDLE_OFF_MIN must be a number of minutes above 0, up to 10000.");
  }

  const apiToken = dev ? "dev-api" : env.API_TOKEN?.trim();
  const deviceToken = dev ? "dev-device" : env.DEVICE_TOKEN?.trim();
  if (!apiToken || !deviceToken) throw new Error("Set API_TOKEN and DEVICE_TOKEN, or HELM_DEV=1 to try it locally.");
  if (apiToken === deviceToken) throw new Error("API_TOKEN and DEVICE_TOKEN must be different.");

  const remoteToken = dev ? "dev-remote" : env.REMOTE_TOKEN?.trim() || undefined;
  if (remoteToken === apiToken || remoteToken === deviceToken) throw new Error("REMOTE_TOKEN must differ from API_TOKEN and DEVICE_TOKEN.");

  const deepseekKey = env.DEEPSEEK_API_KEY?.trim() || undefined;
  // Checked here because fetch would quote a malformed key in its own error.
  if (deepseekKey && !/^[\x21-\x7e]+$/.test(deepseekKey)) throw new Error("DEEPSEEK_API_KEY has characters that are not allowed.");

  const tavilyKey = env.TAVILY_KEY?.trim() || undefined;
  if (tavilyKey && !/^[\x21-\x7e]+$/.test(tavilyKey)) throw new Error("TAVILY_KEY has characters that are not allowed.");

  const user = env.ICLOUD_ACCOUNT?.trim();
  const password = env.ICLOUD_PASSWORD?.trim();
  if (Boolean(user) !== Boolean(password)) throw new Error("Set both ICLOUD_ACCOUNT and ICLOUD_PASSWORD, or neither.");

  const origins = env.WEB_ORIGINS || (dev ? "http://localhost:5173,http://127.0.0.1:5173" : "");
  const webOrigins = origins.split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
  return { dev, port, backupUrl: env.BACKUP_URL?.trim() || undefined, idleOffMinutes, apiToken, deviceToken, remoteToken, webOrigins, deepseekKey, tavilyKey, icloud: user && password ? { user, password } : undefined };
}
