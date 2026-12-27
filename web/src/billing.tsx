import { useCallback, useEffect, useState } from "react";
import type { Bill, Billing as BillingData, Helper, Usage } from "../../shared/contract.ts";
import { type Api, ApiError, reason } from "./api.ts";
import type { Connection } from "./connection.ts";

async function askBilling(connection: Connection): Promise<BillingData> {
  const response = await fetch(new URL("/api/billing", location.origin), {
    headers: { Authorization: `Bearer ${connection.token}` },
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  const data = await response?.json().catch(() => null);
  if (response?.ok && data?.bills) return data;
  if (response?.status === 401) throw new Error("The billing function refused the token. Its API_TOKEN must be the server's.");
  throw new Error(data?.error ?? "The billing function did not answer. It runs on Vercel, next to this page.");
}

function money(cents: number): string {
  if (cents > 0 && cents < 1) return "under $0.01";
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

function amount({ amount: value, unit, limit }: Usage): string {
  if (value === null) return "";
  const short = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: n < 10 ? 2 : 0 });
  const tiny = value > 0 && value < 0.01 ? "under 0.01" : short(value);
  return `${tiny}${limit === null ? "" : ` of ${short(limit)}`} ${unit ?? ""}`.trim();
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** Neon calls its plans free_v3 and so on. */
const planName = (plan: string) => (/^free/i.test(plan) ? "Free plan" : plan);

/** What Helm's own agent used, in the shape of the other bills. */
function deepseek({ limit, today, month }: Helper): Bill {
  const count = (name: string, amount: number, most: number | null = null): Usage => ({ name, amount, unit: null, limit: most, cents: null });
  return {
    ...NO_BILL,
    usage: [
      count("Tokens today (UTC)", today.tokens, limit),
      count("Calls this month", month.calls),
      count("Tokens sent this month", month.input),
      count("Of those, cached", month.cached),
      count("Tokens received this month", month.output),
    ],
  };
}
const NO_BILL: Bill = {
  name: "DeepSeek", status: "ok", problem: null, plan: null, period: null, project_cents: null, account_due_cents: null, credit: null, usage: [], link: "https://platform.deepseek.com/usage",
};

/** `api`: null while the server is off, which is then not asked. */
export function Billing({ connection, api }: { connection: Connection; api: Api | null }) {
  const [helper, setHelper] = useState<Helper | string | null>(null); // or why it could not be read
  const [data, setData] = useState<BillingData | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    setProblem("");
    try {
      setData(await askBilling(connection));
    } catch (caught) {
      setProblem(reason(caught));
    }
    setBusy(false);
  }, [connection]);
  const loadHelper = useCallback(async () => {
    // A server that doesn't answer is told of elsewhere
    setHelper(api && (await api.helper().catch((caught) => (caught instanceof ApiError && caught.status === 0 ? null : reason(caught)))));
  }, [api]);
  useEffect(() => void load(), [load]);
  useEffect(() => void loadHelper(), [loadHelper]);

  return (
    <>
      <p className="hint">Asked live from each provider, for this month so far. Nothing is estimated. Providers can be a few hours behind.</p>
      {problem && <p role="alert" className="problem">{problem}</p>}
      {data?.bills.map((bill) => <Provider key={bill.name} bill={bill} />)}
      {typeof helper === "string" ? <Provider bill={{ ...NO_BILL, status: "failed", problem: helper }} />
        : helper?.ready && <Provider bill={deepseek(helper)} total={helper.balance ? `${helper.balance} left` : helper.on ? "No balance given" : "Switched off"} />}
      {!data && !problem && <p className="empty">Asking the providers.</p>}
      <p className="actions">
        <button disabled={busy} onClick={() => {
          void load();
          void loadHelper();
        }}>{busy ? "Asking" : "Ask again"}</button>
        {data && <span className="hint">Asked at {new Date(data.checked_at).toLocaleTimeString()}</span>}
      </p>
    </>
  );
}

function Provider({ bill, total }: { bill: Bill; total?: string }) {
  const free = bill.plan !== null && /^free/i.test(bill.plan);
  return (
    <section className="bill" aria-label={bill.name}>
      <div className="section-head">
        <h2>{bill.name}</h2>
        {bill.status === "ok" && (
          <strong>{total ?? (bill.project_cents !== null ? money(bill.project_cents) : free ? "Free plan" : "No amount given")}</strong>
        )}
      </div>
      {bill.status === "failed" && <p role="alert" className="problem">{bill.name} could not be read. {bill.problem}</p>}
      {bill.status === "not set up" && <p className="empty">Not connected. Add its variables on Vercel, and deploy again.</p>}
      {bill.status === "ok" && (
        <>
          <p className="facts">
            {bill.plan && <span>{planName(bill.plan)}</span>}
            {bill.period && <span>{day(bill.period.start)} to {day(bill.period.end)}</span>}
            {bill.credit && <span>{money(bill.credit.left_cents)} of {money(bill.credit.of_cents)} credit left, shared by the whole account</span>}
            {bill.account_due_cents !== null && <span>Whole account to pay: {money(bill.account_due_cents)}</span>}
          </p>
          {bill.usage.length === 0 && <p className="empty">Nothing used yet, or not counted yet.</p>}
          <ul className="list">
            {bill.usage.map((usage) => (
              <li key={usage.name} className="row">
                <span className="row-text">{usage.name}</span>
                <span className="row-status">{[amount(usage), usage.cents === null ? "" : money(usage.cents)].filter(Boolean).join(", ")}</span>
              </li>
            ))}
          </ul>
          {bill.link && <p className="hint"><a href={bill.link} target="_blank" rel="noreferrer">Open {bill.name}</a></p>}
        </>
      )}
    </section>
  );
}
