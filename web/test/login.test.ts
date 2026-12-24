// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import login from "../api/login.ts";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("API_TOKEN", "api-secret");
  vi.stubEnv("LOGIN_EMAIL", "Me@helm.example");
  vi.stubEnv("LOGIN_PASSWORD", "open sesame");
  vi.stubEnv("VITE_API_URL", "https://api.helm.example/");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const send = (body: unknown, method = "POST") =>
  login.fetch(new Request("https://helm.example/api/login", { method, body: method === "POST" ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined }));

it("gives the token for the right email and password, and tells no cache to keep it", async () => {
  const answer = await send({ email: " me@helm.example ", password: "open sesame" });
  expect(answer.status).toBe(200);
  expect(answer.headers.get("Cache-Control")).toBe("no-store");
  expect(await answer.json()).toEqual({ token: "api-secret", server: "https://api.helm.example" });
});

it("refuses anything else after a pause, without saying which part was wrong", async () => {
  for (const [email, password] of [["me@helm.example", "Open sesame"], ["you@helm.example", "open sesame"], ["", ""]]) {
    let answer: Response | undefined;
    void send({ email, password }).then((a) => (answer = a));
    await vi.advanceTimersByTimeAsync(900);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(answer!.status).toBe(401);
    expect(await answer!.json()).toEqual({ error: "Wrong email or password." });
  }
});

it("refuses requests that are not a sign-in", async () => {
  expect((await send(null, "GET")).status).toBe(405);
  for (const body of ["{", "null", { email: "me@helm.example" }, { email: ["me@helm.example"], password: "open sesame" }]) expect((await send(body)).status).toBe(400);
});

it("lets nobody in when a setting is missing", async () => {
  for (const name of ["API_TOKEN", "LOGIN_EMAIL", "LOGIN_PASSWORD", "VITE_API_URL"]) {
    vi.stubEnv(name, "");
    expect((await send({ email: "", password: "" })).status).toBe(404);
    vi.stubEnv(name, "https://x.example");
  }
});
