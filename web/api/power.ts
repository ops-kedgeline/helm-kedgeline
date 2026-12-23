// Vercel Function: turns the server's Fly.io machine on and off. See "Power switch" in docs/contract.md.
// It runs on Vercel because the server can't turn itself on, and the Fly.io token must never reach the browser.
import type { PowerState } from "../../shared/contract.ts";
import { refusal, reply } from "../lib/access.ts";

interface Machine {
  id: string;
  state: string;
}

export default {
  async fetch(request: Request): Promise<Response> {
    const env = process.env;
    const [flyToken, app] = [env.FLY_API_TOKEN, env.FLY_APP];
    if (!flyToken || !app) return reply(404, { error: "The power switch is not set up." });
    const refused = refusal(request);
    if (refused) return refused;

    const server = new URL(env.VITE_API_URL || `https://${app}.fly.dev`).origin;

    async function fly(method: string, path: string): Promise<unknown> {
      const answer = await fetch(`https://api.machines.dev/v1/apps/${app}/machines${path}`, {
        method,
        headers: { Authorization: `Bearer ${flyToken}` },
        signal: AbortSignal.timeout(25_000),
      });
      if (!answer.ok) throw new Error(`Fly.io answered with an error (${answer.status}).`);
      return answer.json();
    }
    const machines = async () =>
      ((await fly("GET", "")) as Machine[]).filter((m) => !["destroying", "destroyed"].includes(m.state));

    async function state(): Promise<PowerState> {
      const states = (await machines()).map((m) => m.state);
      if (states.includes("started")) {
        // The machine runs a moment before the server in it answers.
        const healthy = await fetch(`${server}/healthz`, { signal: AbortSignal.timeout(4_000) }).then((r) => r.ok, () => false);
        return healthy ? "on" : "starting";
      }
      if (states.some((s) => ["stopping", "suspending"].includes(s))) return "stopping";
      return states.every((s) => ["stopped", "suspended", "created"].includes(s)) ? "off" : "starting";
    }

    try {
      if (request.method === "GET") return reply(200, { state: await state(), server });
      if (request.method !== "POST") return reply(405, { error: "Use GET or POST." });

      const { on } = ((await request.json().catch(() => null)) ?? {}) as { on?: unknown };
      if (typeof on !== "boolean") return reply(400, { error: "Send {\"on\": true} or {\"on\": false}." });
      const all = await machines();
      if (all.length === 0) return reply(409, { error: "The server has not been deployed to Fly.io yet.", server });
      const running = all.filter((m) => ["started", "starting"].includes(m.state));
      // Never start a second machine: waiting requests are woken from memory.
      const change = on ? (running.length ? [] : all.slice(0, 1)) : running;
      for (const { id } of change) {
        await fly("POST", `/${id}/${on ? "start" : "stop"}`);
        // Too slow is not a failure: the state below tells how far it got.
        await fly("GET", `/${id}/wait?state=${on ? "started" : "stopped"}&timeout=20`).catch(() => null);
      }
      return reply(200, { state: await state(), server });
    } catch (error) {
      console.error("Power switch:", error instanceof Error ? error.message : error);
      const known = error instanceof Error && error.message.startsWith("Fly.io");
      return reply(502, { error: known ? error.message : "Fly.io did not answer.", server });
    }
  },
};
