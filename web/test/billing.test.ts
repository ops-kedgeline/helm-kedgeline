// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bill, Billing } from "../../shared/contract.ts";

let answers: Record<string, () => Response>;
const json = (body: unknown, status = 200) => () => Response.json(body, { status });
const FLY = "https://fly.io/api/v1/organizations/acme/billing";
const NEON = "https://console.neon.tech/api/v2/projects/np";

beforeEach(() => {
  for (const [name, value] of Object.entries({
    API_TOKEN: "api-secret", FLY_APP: "helm-test", FLY_API_TOKEN: "fly-secret", NEON_PROJECT_ID: "np", NEON_API_KEY: "neon-secret",
    VERCEL_PROJECT_ID: "", BILLING_VERCEL_TOKEN: "", BILLING_VERCEL_TEAM: "",
  })) vi.stubEnv(name, value);
  vi.spyOn(console, "error").mockImplementation(() => {});
  answers = {
    "https://api.machines.dev/v1/apps/helm-test": json({ organization: { slug: "acme" } }),
    [FLY]: json({
      plan: "Free Plan", period: { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z", total_cents: 12 },
      credits: [{ name: "Other", remaining_cents: 1, granted_cents: 1 }, { name: "Free Plan Credit", remaining_cents: 450, granted_cents: 500 }],
    }),
    [`${FLY}/usage?group_by=app&app=helm-test`]: json({
      usage_cents: 3.5, usage: [{ app: "helm-test", products: [{ product: "Machine", quantity: 2, unit: "hours", usage_cents: 3.5 }] }],
    }),
    [NEON]: json({ project: {
      owner: { subscription_type: "free_v3" }, compute_time_seconds: 1800, active_time_seconds: 7200, data_transfer_bytes: 5e6,
      branch_logical_size_limit_bytes: 1e9, consumption_period_start: "2026-12-01T00:00:00Z", consumption_period_end: "2027-01-01T00:00:00Z",
    } }),
    [`${NEON}/branches`]: json({ branches: [{ logical_size: 30e6 }, { logical_size: 2e6 }, {}] }),
  };
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const token = new Headers(init.headers).get("Authorization");
    const host = new URL(input).host;
    expect(token).toBe(`Bearer ${host.includes("neon") ? "neon" : host.includes("vercel") ? "vercel" : "fly"}-secret`);
    const key = host === "api.vercel.com" ? "vercel" : input;
    expect(Object.keys(answers)).toContain(key);
    return answers[key]();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

async function ask(token = "api-secret", method = "GET") {
  const { default: billing } = await import("../api/billing.ts");
  const answer = await billing.fetch(new Request("https://helm.example/api/billing", { method, headers: { Authorization: `Bearer ${token}` } }));
  const text = await answer.text();
  expect(text).not.toMatch(/(fly|neon|vercel)-secret/);
  return { status: answer.status, body: JSON.parse(text) as Billing };
}
const named = (body: Billing, name: string) => body.bills.find((b) => b.name === name) as Bill;

it("passes on what Fly.io and Neon say, and invents nothing", async () => {
  const { body } = await ask();
  expect(named(body, "Fly.io")).toMatchObject({
    status: "ok", plan: "Free Plan", project_cents: 3.5, account_due_cents: 12, credit: { left_cents: 450, of_cents: 500 },
    usage: [{ name: "Machine", amount: 2, unit: "hours", cents: 3.5 }],
  });
  const neon = named(body, "Neon");
  expect(neon).toMatchObject({ status: "ok", plan: "free_v3", project_cents: null, account_due_cents: null });
  expect(neon.usage.map((u) => [u.name, u.amount, u.limit, u.cents])).toEqual([
    ["Compute", 0.5, null, null], ["Time awake", 2, null, null], ["Storage", 32, 1000, null], ["Data sent out", 5, null, null],
  ]);
  expect(named(body, "Vercel").status).toBe("not set up");
});

it("adds up Vercel's charges for this project only", async () => {
  vi.stubEnv("VERCEL_PROJECT_ID", "prj_1");
  vi.stubEnv("BILLING_VERCEL_TOKEN", "vercel-secret");
  const charge = (project: string, cost: number, quantity: number) =>
    JSON.stringify({ BilledCost: cost, ServiceName: "Functions", ConsumedQuantity: quantity, ConsumedUnit: "Hours", Tags: { ProjectId: project } });
  answers.vercel = () => new Response([charge("prj_1", 0.1, 1), charge("prj_1", 0.2, 2), charge("prj_2", 5, 9)].join("\n") + "\n");
  const vercel = named((await ask()).body, "Vercel");
  expect(vercel.project_cents).toBeCloseTo(30);
  expect(vercel.account_due_cents).toBeCloseTo(530);
  expect(vercel.usage).toHaveLength(1);
  expect(vercel.usage[0]).toMatchObject({ name: "Functions", amount: 3, unit: "Hours" });
});

it("shows the others when one fails, without saying why in secret detail", async () => {
  answers[NEON] = json({ message: "neon-secret is wrong" }, 401);
  answers[`${FLY}/usage?group_by=app&app=helm-test`] = json({}, 202);
  const { status, body } = await ask();
  expect(status).toBe(200);
  expect(named(body, "Neon")).toMatchObject({ status: "failed", problem: "It refused the token, which may have expired.", usage: [] });
  expect(named(body, "Fly.io")).toMatchObject({ status: "failed", problem: expect.stringContaining("202") });
});

it("answers only to the API token", async () => {
  expect((await ask("wrong")).status).toBe(401);
  expect((await ask("api-secret", "POST")).status).toBe(405);
  vi.stubEnv("API_TOKEN", "");
  expect((await ask("")).status).toBe(404);
});
