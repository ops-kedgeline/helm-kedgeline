import { useCallback, useEffect, useRef, useState } from "react";
import type { Api } from "./api.ts";
import type { ServerState } from "./server-state.ts";

export const REPORT_MS = 5_000;
const SIGNS = ["pointerdown", "keydown", "wheel"] as const;

/** Tells the server that someone is using this page, so that it stays on: when the page opens or is
 *  shown again, and on a press, key or scroll. At most one report per 5 seconds; the last sign in
 *  that time is reported at its end. A page that is only open reports nothing.
 *  Returns a function for the milliseconds until the server turns itself off, or null if it won't. */
export function useActivity(api: Api, server: ServerState, off: boolean, onFail: () => void): () => number | null {
  const lastSign = useRef(0);
  const limit = useRef<number | null>(null); // the whole time, known after the first report
  const end = useRef<number | null>(null); // as the server last said

  const report = useCallback(() => {
    api.active().then(({ off_in_s: seconds }) => {
      limit.current = seconds === null ? null : seconds * 1000;
      end.current = seconds === null ? null : Date.now() + seconds * 1000;
    }, onFail);
  }, [api, onFail]);

  const { status, checkedAt } = server;
  useEffect(() => {
    if (status && checkedAt) end.current = status.off_in_s === null ? null : checkedAt + status.off_in_s * 1000;
  }, [status, checkedAt]);

  useEffect(() => {
    if (off) return;
    end.current = null; // from before it was off
    let pause: ReturnType<typeof setTimeout> | undefined;
    let again = false;
    function send() {
      again = false;
      report();
      pause = setTimeout(() => {
        pause = undefined;
        if (again) send();
      }, REPORT_MS);
    }
    function sign() {
      lastSign.current = Date.now();
      if (pause === undefined) send();
      else again = true;
    }
    const onVisibility = () => void (document.hidden || sign());
    if (!document.hidden) sign();
    for (const name of SIGNS) addEventListener(name, sign, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(pause);
      for (const name of SIGNS) removeEventListener(name, sign);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [report, off]);

  return useCallback(() => {
    if (end.current === null) return null;
    // A sign that is not reported yet counts already.
    return Math.max(end.current, limit.current === null ? 0 : lastSign.current + limit.current) - Date.now();
  }, []);
}

/** Counts down to the moment the server turns itself off. */
export function Countdown({ left, onEnd }: { left: () => number | null; onEnd: () => void }) {
  const [now, setNow] = useState(left);
  useEffect(() => {
    let over = 0;
    const timer = setInterval(() => {
      const fresh = left();
      setNow(fresh);
      // It should be off by now. Look, and look again while it is not.
      if (fresh === null || fresh > 0) over = 0;
      else if (over++ % 5 === 1) onEnd();
    }, 1_000);
    return () => clearInterval(timer);
  }, [left, onEnd]);

  if (now === null) return null;
  const seconds = Math.max(0, Math.ceil(now / 1000));
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return (
    <span role="timer" className={seconds <= 60 ? "problem" : undefined} title="Starts again when you press, type or scroll on this page">
      {seconds === 0 ? "Turning off" : `Turns off in ${time} if unused`}
    </span>
  );
}
