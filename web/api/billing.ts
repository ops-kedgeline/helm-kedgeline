// Vercel Function: what the project costs, asked live from each provider. See "Billing" in docs/contract.md.
// Nothing here is estimated: no prices, limits or forecasts of our own. What a provider doesn't say is null.
import type { Bill, Billing, Usage } from "../../shared/contract.ts";
import { refusal, reply } from "../lib/access.ts";

const env = process.env;
type Found = Omit<Bill, "name" | "status" | "problem">;

async function get(url: string, token: string): Promise<Response> {
  const answer = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  if (answer.status === 401 || answer.status === 403) throw new Error("It refused the token, which may have expired.");
  // Fly.io answers 202 while it still adds up the usage.
  if (answer.status !== 200) throw new Error(`It answered with status ${answer.status}. Try again in a minute.`);
  return answer;
}

interface FlyProduct { product: string; quantity: number | null; unit: string | null; usage_cents: number }

async function fly(app: string, token: string): Promise<Found> {
  const { organization } = await (await get(`https://api.machines.dev/v1/apps/${app}`, token)).json();
  const base = `https://fly.io/api/v1/organizations/${organization.slug}/billing`;
  const [account, used] = await Promise.all([
    get(base, token).then((r) => r.json()),
    get(`${base}/usage?group_by=app&app=${app}`, token).then((r) => r.json()),
  ]);
  const products: FlyProduct[] = used.usage.flatMap((entry: { products: FlyProduct[] }) => entry.products);
  const credit = account.credits.find((c: { name: string }) => c.name === "Free Plan Credit");
  return {
    plan: account.plan,
    period: account.period && { start: account.period.start, end: account.period.end },
    project_cents: used.usage_cents,
    account_due_cents: account.period?.total_cents ?? null,
    credit: credit ? { left_cents: credit.remaining_cents, of_cents: credit.granted_cents } : null,
    usage: products.map((p) => ({ name: p.product, amount: p.quantity, unit: p.unit, limit: null, cents: p.usage_cents })),
    link: `https://fly.io/dashboard/${organization.slug}/billing`,
  };
}

async function neon(id: string, token: string): Promise<Found> {
  const base = `https://console.neon.tech/api/v2/projects/${id}`;
  const [{ project }, { branches }] = await Promise.all([
    get(base, token).then((r) => r.json()),
    get(`${base}/branches`, token).then((r) => r.json()),
  ]);
  const stored = branches.reduce((sum: number, b: { logical_size?: number }) => sum + (b.logical_size ?? 0), 0);
  const line = (name: string, amount: number, unit: string, limit: number | null = null): Usage => ({ name, amount, unit, limit, cents: null });
  return {
    plan: project.owner?.subscription_type ?? null,
    period: { start: project.consumption_period_start, end: project.consumption_period_end },
    project_cents: null, // Neon's API reports usage, not money
    account_due_cents: null,
    credit: null,
    usage: [
      line("Compute", project.compute_time_seconds / 3600, "CU-hours"),
      line("Time awake", project.active_time_seconds / 3600, "hours"),
      line("Storage", stored / 1e6, "MB", project.branch_logical_size_limit_bytes ? project.branch_logical_size_limit_bytes / 1e6 : null),
      line("Data sent out", project.data_transfer_bytes / 1e6, "MB"),
    ],
    link: `https://console.neon.tech/app/projects/${id}`,
  };
}

interface Charge { BilledCost: number | string; ServiceName: string; ConsumedQuantity: number | string | null; ConsumedUnit: string | null; Tags?: Record<string, string> | null }

async function vercel(project: string, token: string, team: string | undefined): Promise<Found> {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const query = new URLSearchParams({ from: start.toISOString(), to: now.toISOString(), ...(team ? { teamId: team } : {}) });
  const text = await (await get(`https://api.vercel.com/v1/billing/charges?${query}`, token)).text();
  const charges = text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Charge);
  const services = new Map<string, Usage>();
  for (const charge of charges.filter((c) => c.Tags?.ProjectId === project)) {
    const known = services.get(charge.ServiceName) ?? { name: charge.ServiceName, amount: 0, unit: charge.ConsumedUnit, limit: null, cents: 0 };
    services.set(charge.ServiceName, {
      ...known,
      amount: (known.amount ?? 0) + Number(charge.ConsumedQuantity ?? 0),
      cents: (known.cents ?? 0) + Number(charge.BilledCost) * 100,
    });
  }
  const usage = [...services.values()];
  return {
    plan: null,
    period: { start: start.toISOString(), end: now.toISOString() },
    project_cents: usage.reduce((sum, u) => sum + (u.cents ?? 0), 0),
    account_due_cents: charges.reduce((sum, c) => sum + Number(c.BilledCost) * 100, 0),
    credit: null,
    usage,
    link: "https://vercel.com/dashboard/usage",
  };
}

/** One provider that fails must not hide the others. */
async function bill(name: string, ask: (() => Promise<Found>) | null): Promise<Bill> {
  const nothing: Found = { plan: null, period: null, project_cents: null, account_due_cents: null, credit: null, usage: [], link: null };
  if (!ask) return { name, status: "not set up", problem: null, ...nothing };
  try {
    return { name, status: "ok", problem: null, ...(await ask()) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Billing:", name, message);
    return { name, status: "failed", problem: message.startsWith("It ") ? message : "It did not give a usable answer.", ...nothing };
  }
}

export default {
  async fetch(request: Request): Promise<Response> {
    const refused = refusal(request);
    if (refused) return refused;
    if (request.method !== "GET") return reply(405, { error: "Use GET." });
    const [app, flyToken] = [env.FLY_APP, env.FLY_API_TOKEN];
    const [neonProject, neonToken] = [env.NEON_PROJECT_ID, env.NEON_API_KEY];
    const [vercelProject, vercelToken] = [env.VERCEL_PROJECT_ID, env.BILLING_VERCEL_TOKEN];
    const bills = await Promise.all([
      bill("Fly.io", app && flyToken ? () => fly(app, flyToken) : null),
      bill("Neon", neonProject && neonToken ? () => neon(neonProject, neonToken) : null),
      bill("Vercel", vercelProject && vercelToken ? () => vercel(vercelProject, vercelToken, env.BILLING_VERCEL_TEAM) : null),
    ]);
    return reply(200, { checked_at: new Date().toISOString(), bills } satisfies Billing);
  },
};
