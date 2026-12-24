// Vercel Function: trades the email and password for the server's API token.
// It runs on Vercel so that signing in also works while the server is off.
import type { Login } from "../../shared/contract.ts";
import { reply, same } from "../lib/access.ts";

const WRONG_PAUSE_MS = 1_000; // makes guessing slow

export default {
  async fetch(request: Request): Promise<Response> {
    const env = process.env;
    const [user, secret, token, server] = [env.LOGIN_EMAIL, env.LOGIN_PASSWORD, env.API_TOKEN, env.VITE_API_URL];
    if (!user || !secret || !token || !server) return reply(404, { error: "Signing in with a password is not set up." });
    if (request.method !== "POST") return reply(405, { error: "Use POST." });

    const { email, password } = ((await request.json().catch(() => null)) ?? {}) as { email?: unknown; password?: unknown };
    if (typeof email !== "string" || typeof password !== "string") return reply(400, { error: "Send an email and a password." });
    const right = [same(email.trim().toLowerCase(), user.toLowerCase()), same(password, secret)];
    if (right.includes(false)) {
      await new Promise((done) => setTimeout(done, WRONG_PAUSE_MS));
      return reply(401, { error: "Wrong email or password." });
    }
    return reply(200, { token, server: new URL(server).origin } satisfies Login);
  },
};
