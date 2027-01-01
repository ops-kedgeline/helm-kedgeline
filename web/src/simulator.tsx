import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { type Card, FEATURES, type Features, type RemotePress, type ScreenCard, WAKE_WORD, WORDS_MAX, canTalk, isQuestion, toAscii, wrap, CARD_LINES } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { Entries } from "./log.tsx";
import { DARK, arrived, type Look, type Report, type Screen, type Step, barOn, hasMore, keep, light, open, pageOn, past, press, rest, remote as fromWatch, secondsLit, shown, timeUp, untilHalfHour } from "./practice.ts";
import { Preview } from "./preview.tsx";
import type { ServerState } from "./server-state.ts";

const TEST_CARD = "Storm warning for tonight. The harbour master asks every crew to take the sails down before eight, double the mooring lines and tie up all loose rope on deck. High water is at 23:40.";
const TEST_QUESTION = "Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. Ship it?";
const WAIT_S = 10;
const RETRY_MS = 5_000;
const LATE_MS = 2_500; // about as long as a press from a watch takes to get here
interface Props {
  api: Api;
  server: ServerState;
}

/** Practice glasses, and something to send to them. */
export function Simulator({ api, server }: Props) {
  const { refresh, log } = server;
  return (
    <div className="simulator">
      <PracticeGlasses api={api} features={server.status?.features} onDone={refresh} />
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
  const test = (text: string, options?: string[]) => // high: it lights up at once
    void send(() => api.createCard({ source: "simulator", urgency: "high", text, options, idempotency_key: crypto.randomUUID() }));
  return (
    <section aria-labelledby="test">
      <h2 id="test">Send a test</h2>
      <div className="actions">
        <button disabled={busy} onClick={() => test(TEST_CARD)}>Card</button>
        <button disabled={busy} onClick={() => test(TEST_QUESTION, ["Ship it", "Wait", "Ask later"])}>Question</button>
      </div>
      {problem && <p role="alert" className="problem">{problem}</p>}
    </section>
  );
}

interface Practice {
  api: Api;
  features?: Features;
  onDone: () => Promise<unknown>;
  /** Only the display, for a remote to work. */
  bare?: boolean;
}

export function PracticeGlasses({ api, features, onDone, bare }: Practice) {
  const [screen, setScreen] = useState<Screen>(DARK);
  const [said, setSaid] = useState("");
  const [words, setWords] = useState(""); // typed, in place of a voice
  const box = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState("");
  const [hidden, setHidden] = useState(document.hidden);
  const used = useRef(0); // when the wearer last pressed something
  const gone = useRef<{ screen: Screen; at: number }>({ screen: DARK, at: 0 }); // the last screen whose time was up
  const last = useRef<ScreenCard | null>(null); // the last card, which an empty look shows again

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

  const show = useCallback(async (card: ScreenCard, look?: Look) => {
    if (card.id && (!look || isQuestion(card))) await send({ type: "delivered", card_id: card.id }); // else the server knows
    last.current = keep(card) ?? last.current;
    setSaid("");
    // The info bar comes with whatever lights up. Without it the card is still shown
    const bar = look ? null : await api.drillInfoBar().catch(() => null);
    setScreen((now) => light(card, look ? past(look, card) : bar ? arrived(bar, card) : now.on === "wait" ? shown(now.look, card) : undefined));
  }, [api, send]);

  // While dark or waiting for an answer, ask for the next card. A hidden page asks for nothing.
  const dark = !hidden && screen.on === "nothing";
  const waiting = dark || (!hidden && (screen.on === "wait" || (screen.on === "bar" && !screen.asking)));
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

  const take = useCallback(async ({ screen: next, report, look, glance, last: again, said: spoken, open: chosen }: Step, dictated = words) => {
    /** The bar with what waits now, unless the wearer went on meanwhile. */
    const lightBar = async (seen: string[]) => {
      const lit = open(await api.drillInfoBar(), seen);
      setScreen((now) => ((now.on === "talk" || now.on === "wait") && lit.look.infoBar.talk ? { ...now, look: lit.look } : now === next ? lit : now));
    };
    setScreen(next);
    try {
      if (spoken || chosen) {
        const text = dictated.trim();
        if (spoken && !text) {
          setScreen((now) => (now === next ? rest("look" in next ? next.look : undefined).screen : now));
          return setSaid("Nothing was said, so nothing was sent.");
        }
        const event: Report = chosen ? { type: "open", module: chosen } : { type: "said", text, ...spoken };
        const [{ card }] = await Promise.all([send(event), look && lightBar(look).catch(() => undefined)]); // without the bar, the answer still counts
        if (spoken) setWords("");
        if (card) {
          last.current = keep(card) ?? last.current;
          return setScreen((now) => (now.on === "wait" ? light(card, shown(now.look, card)) : now)); // else the wearer went on
        }
        setSaid("Sent. An answer lights up by itself.");
      }
      if (report) {
        const { card } = await send(report);
        if (card) return await show(card);
      }
      if (look && !spoken) return await lightBar(look);
      if (glance) {
        const found = await api.drillGlance(crypto.randomUUID(), glance.seen);
        void onDone();
        if (found) return await show(found, glance);
        return await lightBar([]);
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
    const idle = () => (Date.now() - used.current) / 1000;
    const timer = setTimeout(() => {
      gone.current = { screen, at: Date.now() };
      void take(timeUp(screen, idle()));
    }, secondsLit(screen, idle()) * 1000);
    return () => clearTimeout(timer);
  }, [screen, take]);

  const { agents, todo, calendar, search, remote } = features ?? FEATURES;
  const talk = canTalk(features ?? FEATURES);
  function push(kind: Parameters<typeof press>[1]) {
    used.current = Date.now();
    setProblem("");
    setSaid("");
    if (screen.on === "talk" && kind === "back") setWords("");
    return take(press(screen, kind, talk));
  }
  /** Typed in place of a voice: an answer by name, a reply to what is lit, or something new. */
  function ask(event: FormEvent) {
    event.preventDefault();
    used.current = Date.now();
    setProblem("");
    setSaid("");
    const step = fromWatch(screen, { move: "speak", text: words }, talk);
    if (typeof step === "string") setSaid(step);
    else void take(step);
  }

  // A remote presses the same buttons. The page asks for its presses only while it is in view.
  async function fromRemote({ move, text }: RemotePress) {
    // A late one was meant for what has just gone. Only a card can still be spoken about: a question was put off by then
    const before = Date.now() - gone.current.at < LATE_MS ? gone.current.screen : DARK;
    const lost = screen.on === "nothing" || screen.on === "bar";
    const about = lost && move === "listen" && before.on === "card" && !isQuestion(before.card) ? before : screen;
    used.current = Date.now();
    if (screen.on === "nothing" && about === screen && "card" in before && move !== "speak") return setSaid("The watch's press came just after the glasses went dark, so it did nothing.");
    setProblem("");
    setSaid("");
    const step = fromWatch(about, { move, text }, talk);
    if (typeof step === "string") setSaid(step);
    else await take(step, text);
  }
  const latest = useRef(fromRemote);
  useEffect(() => {
    latest.current = fromRemote;
  });
  const heard = useRef(0); // the last press that counted
  const remoteOn = !hidden && remote;
  useEffect(() => {
    if (!remoteOn) return;
    let ended = false;
    void (async () => {
      while (!ended) {
        try {
          const press = await api.drillRemote(heard.current, WAIT_S);
          if (ended) return;
          if (!press) continue;
          heard.current = press.id;
          await latest.current(press);
        } catch (caught) {
          if (ended) return;
          setProblem(`The remote is not heard. ${reason(caught)} Trying again.`);
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
      }
    })();
    return () => {
      ended = true;
    };
  }, [remoteOn, api]);

  const talking = screen.on === "talk";
  useEffect(() => {
    if (talking) box.current?.focus();
  }, [talking]);
  const replying = (talking && Boolean(screen.from?.card.id)) || (screen.on === "card" && Boolean(screen.card.id)) || screen.on === "ask";
  const page = pageOn(screen);
  const dictated = talking && words.trim() ? { text: wrap(toAscii(words)).slice(-CARD_LINES).join("\n"), dim: false } : {};
  const hint =
    said ? said
    : screen.on === "ask" && screen.option === screen.card.options.length ? "Choose to put the question off and see the next card. Next to go round the answers."
    : screen.on === "ask" ? "Next for the next answer. Choose to send this one. Back to put the question off."
    : screen.on === "talk" ? "Type below. Choose to send it, or Back to drop it."
    : screen.on === "confirm" ? "Choose once more to send your answer. Next to go back to the question."
    : screen.on === "wait" ? "Waiting for an answer."
    : screen.on === "card" && isQuestion(screen.card) ? "Next for the rest of the question. Back to put it off."
    : screen.on === "card" ? [
        !hasMore(screen) ? "Next to go past it." : screen.card.pages.length > 1 ? "Next to turn the page. Back to leave." : "Back to leave.",
        screen.card.id ? (agents || search) && "Choose to reply." : talk && "Choose to try again.",
      ].filter(Boolean).join(" ")
    : screen.on === "menu" ? "Next for the next one. Choose to open it. Back to leave."
    : screen.on === "bar" ? `Next to go through what is waiting.${screen.look.infoBar.menu.length ? " Choose for the menu." : ""}`
    : "Dark, and waiting. Next for the time and the wheel.";
  const say = [search && "any question for the web", agents && `“${WAKE_WORD}” and then your message`, todo && "“todo” for your list", calendar && "“today” for your calendar"].filter(Boolean).join(", or ");
  const display = <Preview page={page && { ...page, ...dictated }} bar={barOn(screen)} />;
  const trouble = problem && <p role="alert" className="problem">{problem}</p>;
  if (bare) return <section aria-label="Glasses">{display}<p role="status" className="hidden">{said}</p>{trouble}</section>;
  return (
    <section className="practice" aria-labelledby="practice">
      <h2 id="practice">Practice glasses</h2>
      {display}
      <p role="status" className="hint">{hint}</p>
      <div className="actions" role="group" aria-label="Controls">
        <button onClick={() => void push("next")}>Next</button>
        <button onClick={() => void push("choose")}>Choose</button>
        <button onClick={() => void push("back")}>Back</button>
      </div>
      <form onSubmit={ask}>
        <label className="field">{replying ? "Your reply" : "Your request"}
          <input ref={box} value={words} maxLength={WORDS_MAX} onChange={(e) => setWords(e.target.value)} />
          <span className="hint">{!talk ? "Nobody listens. Switch on the web search or agents under Config." : replying ? "Type what you would say about it." : talking && screen.module ? "Type your question or message." : `Type ${say}.`}</span>
        </label>
        <button disabled={!talk || !words.trim()}>Send</button>
      </form>
      {trouble}
    </section>
  );
}
