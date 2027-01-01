import { useCallback, useRef, useState } from "react";
import type { Power, PowerState } from "../../shared/contract.ts";
import { reason } from "./api.ts";
import type { Connection } from "./connection.ts";
import { useRefresh } from "./server-state.ts";

export const POWER_POLL_MS = 2_000;
const GIVE_UP_MS = 60_000;

/** Whether the server runs. With `restart` it is started again, or started at all. Null when this page has no switch for that server. */
export async function askPower(connection: Connection, restart = false): Promise<PowerState | null> {
  const response = await fetch(new URL("/api/power", location.origin), {
    method: restart ? "POST" : "GET",
    headers: { Authorization: `Bearer ${connection.token}` },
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

  async function restart() {
    const before = state;
    setProblem("");
    setState("starting");
    since.current = 0;
    presses.current++;
    try {
      const fresh = await askPower(connection, true);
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

  return { state, problem, restart, recheck };
}

export type PowerSwitch = ReturnType<typeof usePower>;

/** For when the server hangs, or is off. Nothing is lost: its data is on a disk. */
export function PowerButton({ power }: { power: PowerSwitch }) {
  const { state, problem, restart } = power;
  if (!state && !problem) return null;
  const moving = state === "starting" || state === "stopping";
  return (
    <div className="power">
      {state && <button className="quiet" disabled={moving && !problem} onClick={() => void restart()}>{state === "off" ? "Turn on" : moving ? `Server ${state}` : "Restart server"}</button>}
      {problem && <p role="alert" className="problem">{problem}</p>}
    </div>
  );
}
