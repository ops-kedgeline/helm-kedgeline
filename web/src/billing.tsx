import { useCallback, useEffect, useState } from "react";
import type { Bill, Billing as BillingData, Usage } from "../../shared/contract.ts";
import { reason } from "./api.ts";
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

export function Billing({ connection }: { connection: Connection }) {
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
  useEffect(() => void load(), [load]);

  return (
    <>
      <p className="hint">Asked live from each provider, for this month so far. Nothing is estimated. Providers can be a few hours behind.</p>
      {problem && <p role="alert" className="problem">{problem}</p>}
      {data?.bills.map((bill) => <Provider key={bill.name} bill={bill} />)}
      {!data && !problem && <p className="empty">Asking the providers.</p>}
      <p className="actions">
        <button disabled={busy} onClick={() => void load()}>{busy ? "Asking" : "Ask again"}</button>
        {data && <span className="hint">Asked at {new Date(data.checked_at).toLocaleTimeString()}</span>}
      </p>
    </>
  );
}

function Provider({ bill }: { bill: Bill }) {
  const free = bill.plan !== null && /^free/i.test(bill.plan);
  return (
    <section className="bill" aria-label={bill.name}>
      <div className="section-head">
        <h2>{bill.name}</h2>
        {bill.status === "ok" && (
          <strong>{bill.project_cents !== null ? money(bill.project_cents) : free ? "Free plan" : "No amount given"}</strong>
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
