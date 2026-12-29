import { useCallback, useEffect, useRef, useState } from "react";
import { type Card, type Features, MESSAGE_MAX, WAKE_WORD } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { Entries } from "./log.tsx";
import { DARK, arrived, type Look, type Report, type Screen, type Step, barOn, light, linesOn, open, past, press, secondsLit, shown, timeUp, untilHalfHour } from "./practice.ts";
import { Preview } from "./preview.tsx";
import type { ServerState } from "./server-state.ts";

const WAIT_S = 10;
const RETRY_MS = 5_000;
interface Props {
  api: Api;
  server: ServerState;
  worn: boolean;
  setWorn: (worn: boolean) => void;
}

/** Practice glasses, and something to send to them. */
export function Simulator({ api, server, worn, setWorn }: Props) {
  const { refresh, log } = server;
  return (
    <div className="simulator">
      <Glasses api={api} features={server.status?.features} worn={worn} setWorn={setWorn} onDone={refresh} />
      <div>
        <TestCards api={api} onDone={refresh} />
        <section aria-labelledby="lately">
          <div className="section-head">
            <h2 id="lately">What happened</h2>
            <a href="#/log">Whole log</a>
          </div>
          {log ? <Entries entries={log.slice(0, 8)} api={api} server={server} /> : <p className="empty">{server.error ? "Not loaded." : "Loading the log."}</p>}
        </section>
      </div>
    </div>
  );
}

function TestCards({ api, onDone }: { api: Api; onDone: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function send(what: () => Promise<Card>) {
    setBusy(true);
    setProblem("");
    try {
      await what();
      void onDone();
    } catch (caught) {
      setProblem(`Not sent. ${reason(caught)}`);
    }
    setBusy(false);
  }
  const from = { source: "simulator", urgency: "high" } as const; // high: it lights up at once
  return (
    <section aria-labelledby="test">
      <h2 id="test">Send a test</h2>
      <div className="actions">
        <button disabled={busy} onClick={() => void send(() => api.createCard({ ...from, text: "Site is down since 9:40", dedupe_key: crypto.randomUUID() }))}>Card</button>
        <button disabled={busy} onClick={() => void send(() => api.createAsk({ ...from, question: "Build 42 passed. Ship it?", options: ["Ship it", "Wait"], confirm: false, idempotency_key: crypto.randomUUID() }))}>Question</button>
      </div>
      {problem && <p role="alert" className="problem">{problem}</p>}
    </section>
  );
}

function Glasses({ api, features, worn, setWorn, onDone }: { api: Api; features?: Features; worn: boolean; setWorn: (worn: boolean) => void; onDone: () => Promise<unknown> }) {
  const [screen, setScreen] = useState<Screen>(DARK);
  const [said, setSaid] = useState("");
  const [words, setWords] = useState(""); // typed, in place of a voice
  const [problem, setProblem] = useState("");
  const [hidden, setHidden] = useState(document.hidden);
  const last = useRef<Card | null>(null); // the last card, which an empty look shows again

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const send = useCallback(async (report: Report) => {
    const reply = await api.drillEvent({ ...report, event_id: crypto.randomUUID() });
    void onDone();
    return reply;
  }, [api, onDone]);

  const show = useCallback(async (card: Card, look?: Look) => {
    await send({ type: "delivered", card_id: card.id });
    if (card.kind === "info") last.current = card;
    setSaid("");
    // The info bar comes with whatever lights up. Without it the card is still shown
    const bar = look ? null : await api.drillInfoBar().catch(() => null);
    setScreen((now) => light(card, look ? past(look, card) : now.on === "wait" ? shown(now.look) : bar ? arrived(bar, card) : undefined));
  }, [api, send]);

  // While dark or waiting for an answer, ask for the next card, as the bridge does. A hidden page asks for nothing.
  const dark = worn && !hidden && screen.on === "nothing";
  const waiting = dark || (worn && !hidden && (screen.on === "wait" || (screen.on === "bar" && screen.byItself)));
  useEffect(() => {
    if (!waiting) return;
    let ended = false;
    void (async () => {
      while (!ended) {
        let pause = 250;
        try {
          const card = await api.drillNext(WAIT_S);
          if (ended) return;
          setProblem("");
          if (card) return await show(card);
        } catch (caught) {
          if (ended) return;
          setProblem(`${reason(caught)} Trying again.`);
          pause = RETRY_MS;
        }
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    })();
    return () => {
      ended = true;
    };
  }, [waiting, api, show]);

  /** Lights the info bar by itself, unless something else came up. */
  const strike = useCallback(async () => {
    try {
      const infoBar = await api.drillInfoBar();
      if (infoBar.show.chime) setScreen((now) => (now.on === "nothing" ? { ...open(infoBar), byItself: true } : now));
    } catch (caught) {
      setProblem(`The info bar could not be shown. ${reason(caught)}`);
    }
  }, [api]);

  useEffect(() => {
    if (!dark) return;
    const timer = setTimeout(() => void strike(), untilHalfHour(new Date()) + 500);
    return () => clearTimeout(timer);
  }, [dark, strike]);

  const take = useCallback(async ({ screen: next, report, look, glance, last: again, said: spoken }: Step) => {
    setScreen(next);
    if (next.on === "talk") setWords("");
    try {
      if (spoken) {
        const text = words.trim();
        if (!text) {
          setScreen(DARK);
          return setSaid("Nothing was said, so nothing was sent.");
        }
        const { show: note, todos } = await send({ type: "message", text, ...spoken });
        if (note || todos) {
          return setScreen((now) => {
            if (now.on !== "wait") return now; // the wearer went on
            const up = shown(now.look);
            return todos ? { on: "todo", pages: todos, at: 0, look: up } : { on: "note", text: note!, look: up };
          });
        }
        setSaid("Sent to your agents.");
      }
      if (report) await send(report);
      if (look) {
        const lit = open(await api.drillInfoBar());
        return setScreen((now) => ((now.on === "talk" || now.on === "wait") && lit.look.infoBar.talk ? { ...now, look: lit.look } : lit));
      }
      if (glance) {
        const found = await api.drillGlance(crypto.randomUUID(), glance.seen);
        void onDone();
        if (found.kind === "card") return await show(found.card, glance);
        setScreen(DARK);
      }
      if (!again) return;
      setSaid(last.current ? "Nothing new, so the last card is shown again." : "Nothing is waiting.");
      if (last.current) setScreen(light(last.current, again));
    } catch (caught) {
      setProblem(`That did not reach the server. ${reason(caught)}`);
    }
  }, [api, send, show, onDone, words]);

  useEffect(() => {
    if (screen.on === "nothing") return;
    const timer = setTimeout(() => void take(timeUp(screen)), secondsLit(screen) * 1000);
    return () => clearTimeout(timer);
  }, [screen, take]);

  function push(kind: Parameters<typeof press>[1]) {
    setProblem("");
    setSaid("");
    void take(press(screen, kind, talk));
  }

  const { agents = true, todo = false } = features ?? {};
  const talk = agents || todo;
  const topic = screen.on === "talk" ? screen.from : undefined;
  const hint =
    said ? said
    : !worn ? "They are off. Put them on to receive what is sent, in place of the real glasses."
    : screen.on === "ask" ? "Next for the next answer, and then past the question. Speak to choose this answer."
    : screen.on === "talk" ? "Listening. Speak again to send it, or Back to drop it."
    : screen.on === "confirm" ? "Speak once more to send your answer. Next to go back to the question."
    : screen.on === "wait" ? "Waiting for an answer."
    : screen.on === "card" ? `Next to go past it.${agents ? " Speak to reply." : ""}`
    : screen.on === "note" ? `Next to go past it.${talk ? " Speak to try again." : ""}`
    : screen.on === "todo" ? `${screen.pages.length > 1 ? "Next to scroll. " : ""}Back to leave.${agents ? " Speak to tell your agents what to change." : ""}`
    : screen.on === "bar" ? `Next to go through what is waiting.${talk ? " Speak to say something." : ""}`
    : `Dark, and waiting. Next for the time.${talk ? " Speak to say something." : ""}`;
  const say = [agents && `“${WAKE_WORD}” and then your message`, todo && "“todo” for your list"].filter(Boolean).join(", or ");
  return (
    <section className="practice" aria-labelledby="practice">
      <h2 id="practice">Practice glasses</h2>
      <Preview lines={worn ? linesOn(screen) : []} bar={worn ? barOn(screen) : []} />
      <p role="status" className="hint">{hint}</p>
      {worn && screen.on === "talk" && (
        <label className="field">{topic?.on === "card" ? `Your reply to “${topic.card.text}”` : topic?.on === "todo" ? "About your list" : "Your message"}
          <input value={words} maxLength={MESSAGE_MAX} onChange={(e) => setWords(e.target.value)} autoFocus />
          <span className="hint">Type {topic?.on === "card" || topic?.on === "todo" ? "what you would say" : say}. The microphone comes with the real glasses.</span>
        </label>
      )}
      {worn ? (
        <>
          <div className="actions" role="group" aria-label="Controls">
            <button onClick={() => push("next")}>Next</button>
            <button onClick={() => push("speak")}>Speak</button>
            <button onClick={() => push("back")}>Back</button>
          </div>
          <button className="quiet" onClick={() => {
            setWorn(false);
            setScreen(DARK);
            setSaid("");
            setProblem("");
          }}>Take off</button>
        </>
      ) : (
        <button className="primary" onClick={() => setWorn(true)}>Put on</button>
      )}
      {problem && <p role="alert" className="problem">{problem}</p>}
    </section>
  );
}
