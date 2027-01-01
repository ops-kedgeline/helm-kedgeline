import { useCallback, useEffect, useRef, useState } from "react";
import { CARD_LINES, FEATURES, type Features, type RemotePress, type ScreenCard, WORDS_MAX, canTalk, isQuestion, toAscii, wrap } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { DARK, arrived, type Look, type Report, type Screen, type Step, barOn, keep, light, open, pageOn, past, press, rest, remote as fromWatch, secondsLit, shown, timeUp, untilHalfHour } from "./practice.ts";
import { Preview } from "./preview.tsx";

const WAIT_S = 10;
const RETRY_MS = 5_000;
const LATE_MS = 2_500; // about as long as a press from a watch takes to get here
interface Practice {
  api: Api;
  features?: Features;
  onDone: () => Promise<unknown>;
  /** Only the display, for a remote to work. */
  bare?: boolean;
}

/** The glasses in the browser, with real cards and real answers. */
export function PracticeGlasses({ api, features, onDone, bare }: Practice) {
  const [screen, setScreen] = useState<Screen>(DARK);
  const [said, setSaid] = useState("");
  const [words, setWords] = useState(""); // typed, in place of a voice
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

  const { remote } = features ?? FEATURES;
  const talk = canTalk(features ?? FEATURES);
  function push(kind: Parameters<typeof press>[1]) {
    used.current = Date.now();
    setProblem("");
    setSaid("");
    if (screen.on === "talk" && kind === "back") setWords("");
    return take(press(screen, kind, talk));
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
  const page = pageOn(screen);
  const dictated = talking && words.trim() ? { text: wrap(toAscii(words)).slice(-CARD_LINES).join("\n"), dim: false } : {};
  const display = <Preview page={page && { ...page, ...dictated }} bar={barOn(screen)} />;
  const trouble = problem && <p role="alert" className="problem">{problem}</p>;
  if (bare) return <section aria-label="Glasses">{display}<p role="status" className="hidden">{said}</p>{trouble}</section>;
  return (
    <section className="practice" aria-label="Glasses">
      {display}
      <div className="actions" role="group" aria-label="Controls">
        <button onClick={() => void push("next")}>Next</button>
        <button onClick={() => void push("choose")}>Choose</button>
        <button onClick={() => void push("back")}>Back</button>
      </div>
      {talking && (
        <form onSubmit={(event) => { event.preventDefault(); void push("choose"); }}>
          <label className="field">The glasses are listening. Type what you would say
            <input value={words} maxLength={WORDS_MAX} onChange={(e) => setWords(e.target.value)} autoFocus />
          </label>
        </form>
      )}
      <p role="status" className="hint">{said || (screen.on === "nothing" && "Press Next to light them.")}</p>
      {trouble}
    </section>
  );
}
