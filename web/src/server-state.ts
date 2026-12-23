import { useCallback, useEffect, useRef, useState } from "react";
import type { Card } from "../../shared/contract.ts";
import { type Api, ApiError, type ServerStatus, reason } from "./api.ts";
import { isOpen, outcome } from "./format.ts";
import { mergeQuestions, mergeRecent } from "./inbox-state.ts";

export type Filter = "all" | "held" | "dropped";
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

export function useServerState(api: Api, onInbox: boolean) {
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [questions, setQuestions] = useState<Card[]>([]);
  const [filter, setFilter] = useState<Filter>("all");
  const [list, setList] = useState<{ filter: Filter; cards: Card[]; more: boolean } | null>(null);
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [error, setError] = useState<ApiError | null>(null);
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const round = useRef(0); // a reply from before the last filter change is ignored

  const refresh = useCallback(async () => {
    const mine = ++round.current;
    try {
      const [freshStatus, asks, page] = await Promise.all([
        api.status(),
        onInbox ? api.cards({ kind: "ask", limit: PAGE }) : null,
        onInbox ? api.cards({ limit: PAGE, status: filter === "all" ? undefined : filter }) : null,
      ]);
      if (asks) {
        // Rare: an open question older than the newest 50.
        let batch = asks;
        while (batch.length === PAGE && asks.filter(isOpen).length < freshStatus.counts.open_asks) {
          batch = await api.cards({ kind: "ask", limit: PAGE, before: batch[PAGE - 1].id });
          asks.push(...batch);
        }
      }
      if (mine !== round.current) return true;
      setStatus(freshStatus);
      if (asks) setQuestions((old) => mergeQuestions(old, asks));
      if (page) {
        setList((old) => {
          const known = new Set(old?.filter === filter ? old.cards.map((card) => card.id) : []);
          const joined = page.some((card) => known.has(card.id));
          return {
            filter,
            cards: mergeRecent(joined ? old!.cards : [], page, PAGE),
            more: page.length === PAGE && (joined ? old!.more : true),
          };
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
  }, [api, onInbox, filter]);

  useRefresh(refresh, onInbox ? POLL_MS : null);

  // Coming back to the inbox starts with a clean list of questions.
  useEffect(() => {
    if (!onInbox) {
      setQuestions((old) => old.filter(isOpen));
      setNotes({});
    }
  }, [onInbox]);

  async function loadMore() {
    if (!list?.cards.length) return;
    const older = await api.cards({ limit: PAGE, status: filter === "all" ? undefined : filter, before: list.cards[list.cards.length - 1].id });
    setList((old) => {
      if (old?.filter !== filter) return old; // the filter changed meanwhile
      const known = new Set(old.cards.map((card) => card.id));
      return { filter, cards: [...old.cards, ...older.filter((card) => !known.has(card.id))], more: older.length === PAGE };
    });
  }

  function put(card: Card) {
    const swap = (list: Card[]) => list.map((old) => (old.id === card.id ? card : old));
    setQuestions(swap);
    setList((old) => old && { ...old, cards: swap(old.cards) });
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

  const shown = list?.filter === filter ? list : null;
  return { status, questions, recent: shown?.cards ?? null, hasMore: shown?.more ?? false, filter, notes, error, checkedAt, refresh, setFilter, loadMore, answer, dismiss, clearClosed };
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
