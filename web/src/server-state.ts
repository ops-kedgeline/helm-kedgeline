import { useCallback, useEffect, useRef, useState } from "react";
import type { Card, LogEntry } from "../../shared/contract.ts";
import { type Api, ApiError, type ServerStatus, reason } from "./api.ts";
import { isOpen, outcome } from "./format.ts";
import { mergeLog, mergeQuestions, updateLog } from "./log-state.ts";

export const POLL_MS = 10_000;
const PAGE = 50;

/** The time, moving on every 15 seconds so ages stay right. */
export function useNow(): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** Runs once now and again each time the tab is shown. With `every`, repeats
 *  while the tab is visible. Hidden tabs ask for nothing: each request keeps
 *  the server and database awake. `run` returns false to stop repeating. */
export function useRefresh(run: () => Promise<boolean>, every: number | null) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let ended = false;
    async function tick() {
      clearTimeout(timer);
      if (busy || ended || document.hidden) return;
      busy = true;
      const goOn = await run();
      busy = false;
      if (goOn && every !== null && !ended && !document.hidden) timer = setTimeout(tick, every);
    }
    function onVisibility() {
      if (document.hidden) clearTimeout(timer);
      else void tick();
    }
    void tick();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      ended = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [run, every]);
}

/** A line under a question: what happened to the last thing you pressed. */
export interface Note {
  sending?: boolean;
  problem?: string;
}

/** `live`: the log is on the screen, so keep it fresh. */
export function useServerState(api: Api, live: boolean) {
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [questions, setQuestions] = useState<Card[]>([]);
  const [log, setLog] = useState<{ entries: LogEntry[]; more: boolean } | null>(null);
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [error, setError] = useState<ApiError | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const round = useRef(0); // an overtaken reply is ignored

  const refresh = useCallback(async () => {
    const mine = ++round.current;
    try {
      const [freshStatus, asks, lines] = await Promise.all([
        api.status(),
        live ? api.cards({ questions: true, limit: PAGE }) : null,
        live ? api.log({ limit: PAGE }) : null,
      ]);
      if (asks) {
        // Rare: an open question older than the newest 50.
        let batch = asks;
        while (batch.length === PAGE && asks.filter(isOpen).length < freshStatus.counts.open_asks) {
          batch = await api.cards({ questions: true, limit: PAGE, before: batch[PAGE - 1].id });
          asks.push(...batch);
        }
      }
      if (mine !== round.current) return true;
      setStatus(freshStatus);
      if (asks) setQuestions((old) => mergeQuestions(old, asks));
      if (lines) {
        setLog((old) => {
          const known = new Set(old?.entries.map((entry) => entry.id));
          const joined = lines.some((entry) => known.has(entry.id));
          return { entries: mergeLog(old?.entries ?? [], lines, PAGE), more: lines.length === PAGE && (joined ? old!.more : true) };
        });
      }
      setError(null);
      setCheckedAt(Date.now());
      return true;
    } catch (caught) {
      if (mine !== round.current) return true;
      const problem = caught instanceof ApiError ? caught : new ApiError(0, reason(caught));
      setError(problem);
      return problem.status !== 401;
    }
  }, [api, live]);

  useRefresh(refresh, live ? POLL_MS : null);

  // Coming back to the log starts with a clean list of questions.
  useEffect(() => {
    if (!live) {
      setQuestions((old) => old.filter(isOpen));
      setNotes({});
    }
  }, [live]);

  async function loadMore() {
    const older = await api.log({ limit: PAGE, before: log!.entries.at(-1)!.id });
    setLog((old) => {
      const known = new Set(old!.entries.map((entry) => entry.id));
      return { entries: [...old!.entries, ...older.filter((entry) => !known.has(entry.id))], more: older.length === PAGE };
    });
  }

  function put(card: Card) {
    setQuestions((list) => list.map((old) => (old.id === card.id ? card : old)));
    setLog((old) => old && { ...old, entries: updateLog(old.entries, card) });
  }

  function note(id: string, value: Note) {
    setNotes((old) => ({ ...old, [id]: value }));
  }

  /** Shows the result at once, then puts it right if the server disagrees. */
  async function close(card: Card, expected: Card, send: () => Promise<Card>) {
    put(expected);
    note(card.id, { sending: true });
    try {
      put(await send());
      note(card.id, {});
      void refresh(); // for the new line in the log
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) {
        const actual = await api.card(card.id).catch(() => null);
        put(actual ?? card);
        // An earlier try got through although its reply never arrived.
        const same = actual?.status === expected.status && actual.answer === expected.answer && actual.answered_via !== "glasses";
        note(card.id, same ? {} : { problem: tooLate(actual) });
      } else {
        put(card);
        const unsure = caught instanceof ApiError && caught.status === 0;
        note(card.id, { problem: unsure ? "The server did not answer, so this may not have been sent. Try again." : `Not sent. ${reason(caught)}` });
      }
    }
  }

  const answer = (card: Card, option: number) =>
    close(card, { ...card, status: "answered", answer: option, answered_via: "web" }, () => api.answer(card.id, option));
  const dismiss = (card: Card) => close(card, { ...card, status: "dismissed" }, () => api.dismiss(card.id));

  function clearClosed() {
    setQuestions((old) => old.filter(isOpen));
  }

  return { status, questions, log: log?.entries ?? null, hasMore: log?.more ?? false, notes, error, checkedAt, refresh, loadMore, answer, dismiss, clearClosed };
}

export type ServerState = ReturnType<typeof useServerState>;

function tooLate(actual: Card | null): string {
  if (!actual) return "This was already closed, so your choice was not used.";
  if (actual.status === "answered" && actual.answered_via === "glasses") {
    return "You had already answered this on the glasses. That answer stands.";
  }
  if (actual.status === "expired") return "This expired before your choice arrived.";
  return `This was already closed. ${outcome(actual)}.`;
}
