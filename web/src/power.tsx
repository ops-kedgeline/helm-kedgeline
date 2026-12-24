import { type ReactNode, useCallback, useRef, useState } from "react";
import type { Power, PowerState } from "../../shared/contract.ts";
import { reason } from "./api.ts";
import type { Connection } from "./connection.ts";
import { useRefresh } from "./server-state.ts";

export const POWER_POLL_MS = 2_000;
const GIVE_UP_MS = 60_000;

/** Reads the power switch, or sets it. Null when this page has no switch for that server. */
export async function askPower(connection: Connection, on?: boolean): Promise<PowerState | null> {
  const response = await fetch(new URL("/api/power", location.origin), {
    method: on === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${connection.token}`, ...(on === undefined ? {} : { "Content-Type": "application/json" }) },
    body: on === undefined ? undefined : JSON.stringify({ on }),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  }).catch(() => null);
  if (!response) throw new Error("The power switch did not answer.");
  // Without the function, such as on this computer, there is an error or a page here.
  const data = (await response.json().catch(() => null)) as (Partial<Power> & { error?: string }) | null;
  if (data?.server !== connection.url) return null;
  if (!response.ok || !data.state) throw new Error(data.error ?? "The power switch did not answer.");
  return data.state;
}

export function usePower(connection: Connection) {
  const [state, setState] = useState<PowerState | null>(null);
  const [problem, setProblem] = useState("");
  const [round, setRound] = useState(0); // a new round starts checking again
  const since = useRef(0);
  const presses = useRef(0); // odd while the button's request is on its way

  const check = useCallback(async () => {
    // A check that the button overtook has old news, and must not hide what the button did
    const before = presses.current;
    const overtaken = () => before % 2 === 1 || before !== presses.current;
    try {
      const fresh = await askPower(connection);
      if (overtaken()) return false;
      setState(fresh);
      setProblem("");
      if (fresh !== "starting" && fresh !== "stopping") {
        since.current = 0;
        return false;
      }
      since.current ||= Date.now();
      if (Date.now() - since.current < GIVE_UP_MS) return true;
      setProblem(`Still ${fresh} after a minute. Look at the server's log with: fly logs`);
    } catch (caught) {
      if (!overtaken()) setProblem(reason(caught));
    }
    return false;
  }, [connection, round]);
  useRefresh(check, POWER_POLL_MS);

  async function turn(on: boolean) {
    const before = state;
    setProblem("");
    setState(on ? "starting" : "stopping");
    since.current = 0;
    presses.current++;
    try {
      const fresh = await askPower(connection, on);
      setState(fresh);
      if (fresh === "starting" || fresh === "stopping") setRound((n) => n + 1);
    } catch (caught) {
      setState(before);
      setProblem(reason(caught));
    } finally {
      presses.current++;
    }
  }

  const recheck = useCallback(() => setRound((n) => n + 1), []);

  return { state, problem, turn, recheck };
}

export type PowerSwitch = ReturnType<typeof usePower>;

/** The server's state, what is said about it, and the button. */
export function PowerButton({ power, children }: { power: PowerSwitch; children: ReactNode }) {
  const { state, problem, turn } = power;
  if (!state && !problem) return null;
  const moving = state === "starting" || state === "stopping";
  return (
    <div className="power">
      {problem && <span role="alert" className="problem">{problem}</span>}
      {state && (
        <>
          <span role="status">Server {state}</span>
          {children}
          <button disabled={moving && !problem} onClick={() => void turn(state === "off" || state === "stopping")}>
            {state === "off" || state === "stopping" ? "Turn on" : "Turn off"}
          </button>
        </>
      )}
    </div>
  );
}
