export interface Config {
  apiToken: string;
  deviceToken: string;
  webOrigins: string[];
}

type Env = Record<string, string | undefined>;

/** Reads the settings, or throws a plain sentence saying what is wrong. */
export function loadConfig(env: Env): Config & { dev: boolean; port: number; databaseUrl: string | undefined } {
  const dev = env.HELM_DEV === "1";
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be a number from 0 to 65535.");

  const apiToken = dev ? "dev-api" : env.API_TOKEN?.trim();
  const deviceToken = dev ? "dev-device" : env.DEVICE_TOKEN?.trim();
  if (!apiToken || !deviceToken) throw new Error("Set API_TOKEN and DEVICE_TOKEN, or HELM_DEV=1 to try it locally.");
  if (apiToken === deviceToken) throw new Error("API_TOKEN and DEVICE_TOKEN must be different.");

  const origins = env.WEB_ORIGINS || (dev ? "http://localhost:5173,http://127.0.0.1:5173" : "");
  const webOrigins = origins.split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
  return { dev, port, databaseUrl: env.DATABASE_URL || undefined, apiToken, deviceToken, webOrigins };
}
