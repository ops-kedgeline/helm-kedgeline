// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import power from "../api/power.ts";

let machines: { id: string; state: string }[];
let calls: string[];
let healthy: boolean;
let flyStatus: number;

beforeEach(() => {
  machines = [{ id: "m1", state: "stopped" }];
  calls = [];
  healthy = true;
  flyStatus = 200;
  vi.stubEnv("API_TOKEN", "api-secret");
  vi.stubEnv("FLY_API_TOKEN", "fly-secret");
  vi.stubEnv("FLY_APP", "helm-test");
  vi.stubEnv("VITE_API_URL", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    if (url.href === "https://helm-test.fly.dev/healthz") {
      expect(init.headers).toBeUndefined(); // no token goes there
      return new Response(null, { status: healthy ? 200 : 503 });
    }
    const [, id, action] = /^\/v1\/apps\/helm-test\/machines(?:\/(\w+)\/(\w+))?$/.exec(url.pathname)!;
    expect(url.origin).toBe("https://api.machines.dev");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer fly-secret");
    if (flyStatus !== 200) return new Response("fly-secret details", { status: flyStatus });
    if (!action) return Response.json(machines);
    calls.push(`${init.method} ${id} ${action}${url.search}`);
    const machine = machines.find((m) => m.id === id)!;
    if (action === "start") machine.state = "started";
    if (action === "stop") machine.state = "stopped";
    return Response.json({ ok: true });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function ask(on?: unknown, token = "api-secret") {
  const answer = await power.fetch(new Request("https://helm.example/api/power", {
    method: on === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: on === undefined ? undefined : JSON.stringify({ on }),
  }));
  const text = await answer.text();
  expect(text).not.toContain("fly-secret");
  return { status: answer.status, ...JSON.parse(text) };
}

it("turns the server on and off", async () => {
  expect(await ask()).toEqual({ status: 200, state: "off", server: "https://helm-test.fly.dev" });
  expect(await ask(true)).toMatchObject({ status: 200, state: "on" });
  expect(await ask(false)).toMatchObject({ status: 200, state: "off" });
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST m1 start", "POST m1 stop"]);
});

it("is only on once the server answers", async () => {
  healthy = false;
  expect(await ask(true)).toMatchObject({ state: "starting" });
  healthy = true;
  expect(await ask()).toMatchObject({ state: "on" });
});

it("never starts a second machine, and stops them all", async () => {
  machines = [{ id: "m1", state: "stopped" }, { id: "m2", state: "started" }];
  await ask(true);
  expect(calls).toEqual([]);
  machines = [{ id: "m1", state: "stopped" }, { id: "m2", state: "stopped" }];
  await ask(true);
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST m1 start"]);
  machines[1].state = "started";
  expect(await ask(false)).toMatchObject({ state: "off" });
});

it("refuses a wrong token and unclear requests without touching the machine", async () => {
  expect((await ask(true, "wrong")).status).toBe(401);
  expect((await ask(true, "")).status).toBe(401);
  expect((await ask("yes")).status).toBe(400);
  expect((await ask(null)).status).toBe(400);
  expect(calls).toEqual([]);
});

it("does nothing until it is set up", async () => {
  vi.stubEnv("FLY_API_TOKEN", "");
  expect((await ask()).status).toBe(404);
});

it("says so when Fly.io fails or nothing is deployed", async () => {
  machines = [];
  expect((await ask(true)).status).toBe(409);
  flyStatus = 401;
  expect(await ask()).toMatchObject({ status: 502, error: "Fly.io answered with an error (401)." });
});

it("tells every in-between state apart, and answers only GET and POST", async () => {
  for (const [states, expected] of [
    [["stopping"], "stopping"], [["suspending"], "stopping"], [["starting"], "starting"], [["replacing"], "starting"],
    [["suspended"], "off"], [["created", "destroyed"], "off"],
  ] as const) {
    machines = states.map((state, i) => ({ id: `m${i}`, state }));
    expect((await ask()).state, states.join()).toBe(expected);
  }
  const answer = await power.fetch(new Request("https://helm.example/api/power", { method: "DELETE", headers: { Authorization: "Bearer api-secret" } }));
  expect(answer.status).toBe(405);
});

it("is still starting when the server refuses the connection, and copes with a slow machine", async () => {
  const real = fetch;
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input.endsWith("/healthz")) throw new TypeError("connection refused");
    if (input.includes("/wait?")) return new Response(null, { status: 408 });
    return real(input, init);
  });
  expect(await ask(true)).toMatchObject({ status: 200, state: "starting" });
});
