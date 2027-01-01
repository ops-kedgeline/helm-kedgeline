import { useCallback, useEffect, useRef, useState } from "react";
import { CARD_LINES, FEATURES, type Features, type RemotePress, type ScreenCard, WORDS_MAX, canTalk, isQuestion, toAscii, wrap } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { Preview } from "./preview.tsx";
import { type Button, DARK, arrived, type Look, type Report, type Screen, type Step, barOn, keep, light, open, pageOn, past, press, rest, remote, secondsLit, shown, timeUp, untilHalfHour } from "./rules.ts";

const WAIT_S = 10;
const RETRY_MS = 5_000;
const LATE_MS = 2_500; // about as long as a press from a watch takes to get here
const DEAF = "Nothing is listening. Switch on Search, To-dos, Calendar or Agents.";

interface Props {
  api: Api;
  features?: Features;
  /** On a phone on its side the text bar only comes up while the glasses listen, and a button asks for it. */
  sideways: boolean;
  onDone: () => Promise<unknown>;
  onLost: () => void;
}

/** The glasses' display, with real cards and real answers, its buttons, and a text bar in place of a voice. */
export function Glasses({ api, features = FEATURES, sideways, onDone, onLost }: Props) {
  const [screen, setScreen] = useState<Screen>(DARK);
  const [said, setSaid] = useState("");
  const [words, setWords] = useState(""); // typed
  const [problem, setProblem] = useState("");
  const [hidden, setHidden] = useState(document.hidden);
  const used = useRef(0); // when the wearer last pressed something
  const gone = useRef<{ screen: Screen; at: number }>({ screen: DARK, at: 0 }); // the last screen whose time was up
  const last = useRef<ScreenCard | null>(null); // the last card, which an empty look shows again
  const field = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const send = useCallback(async (report: Report) => {
    const reply = await api.event({ ...report, event_id: crypto.randomUUID() });
    void onDone();
    return reply;
  }, [api, onDone]);

  const show = useCallback(async (card: ScreenCard, look?: Look) => {
    if (card.id && (!look || isQuestion(card))) await send({ type: "delivered", card_id: card.id }); // else the server knows
    last.current = keep(card) ?? last.current;
    setSaid("");
    // The info bar comes with whatever lights up. Without it the card is still shown
    const bar = look ? null : await api.infoBar().catch(() => null);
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
          const card = await api.next(WAIT_S);
          if (ended) return;
          setProblem("");
          if (card) return await show(card);
        } catch (caught) {
          if (ended) return;
          setProblem(`${reason(caught)} Trying again.`);
          onLost();
          pause = RETRY_MS;
        }
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    })();
    return () => {
      ended = true;
    };
  }, [waiting, api, show, onLost]);

  /** Lights the info bar by itself, unless something else came up. */
  const strike = useCallback(async () => {
    try {
      const infoBar = await api.infoBar();
      if (infoBar.clock) setScreen((now) => (now.on === "nothing" ? { ...open(infoBar), byItself: true } : now));
    } catch (caught) {
      setProblem(`The info bar could not be shown. ${reason(caught)}`);
    }
  }, [api]);

  const { clock } = features;
  useEffect(() => {
    if (!dark || !clock) return;
    const timer = setTimeout(() => void strike(), untilHalfHour(new Date()) + 500);
    return () => clearTimeout(timer);
  }, [dark, clock, strike]);

  const take = useCallback(async ({ screen: next, report, look, glance, last: again, said: spoken, open: chosen }: Step, text = "") => {
    /** The bar with what waits now, unless the wearer went on meanwhile. */
    const lightBar = async (seen: string[]) => {
      const lit = open(await api.infoBar(), seen);
      setScreen((now) => ((now.on === "talk" || now.on === "wait") && lit.look.infoBar.talk ? { ...now, look: lit.look } : now === next ? lit : now));
    };
    setScreen(next);
    try {
      if (spoken || chosen) {
        if (spoken && !text.trim()) {
          setScreen((now) => (now === next ? rest("look" in next ? next.look : undefined).screen : now));
          return setSaid("Nothing was said, so nothing was sent.");
        }
        const event: Report = chosen ? { type: "open", module: chosen } : { type: "said", text: text.trim(), ...spoken };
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
        const found = await api.glance(crypto.randomUUID(), glance.seen);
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
  }, [api, send, show, onDone]);

  useEffect(() => {
    if (screen.on === "nothing") return;
    const idle = () => (Date.now() - used.current) / 1000;
    const timer = setTimeout(() => {
      gone.current = { screen, at: Date.now() };
      // Typed words wait for Send
      void take(screen.on === "talk" && words.trim() ? rest(screen.look, idle()) : timeUp(screen, idle()));
    }, secondsLit(screen, idle()) * 1000);
    return () => clearTimeout(timer);
  }, [screen, take, words]);

  const talk = canTalk(features);
  const asked = screen.on === "ask" || screen.on === "confirm" || (screen.on === "card" && isQuestion(screen.card));
  function begin() {
    used.current = Date.now();
    setProblem("");
    setSaid("");
  }
  function push(button: Button) {
    begin();
    if (button === "back") setWords("");
    void take(press(screen, button, talk), words);
  }

  /** The glasses listen, for as long again with every letter. A question that is lit can be answered whatever is on. */
  function listen() {
    begin();
    if (!talk && !asked) return setSaid(DEAF);
    const step = remote(screen, { move: "listen" }, talk);
    if (typeof step !== "string") void take(step);
  }
  function speak() {
    const text = words.trim();
    begin();
    if (!talk && !asked) return setSaid(DEAF);
    if (!text && screen.on !== "talk") return setSaid("Type what you would say first.");
    const step = remote(screen, { move: "speak", text }, talk);
    if (typeof step === "string") return setSaid(step);
    if (!step.said) setWords(""); // it named an answer
    void take(step, text);
  }

  // The watch presses the same buttons. The page asks for its presses only while it is in view.
  async function fromWatch({ move, text }: RemotePress) {
    // A late one was meant for what has just gone. Only a card can still be spoken about: a question was put off by then
    const before = Date.now() - gone.current.at < LATE_MS ? gone.current.screen : DARK;
    const lost = screen.on === "nothing" || screen.on === "bar";
    const about = lost && move === "listen" && before.on === "card" && !isQuestion(before.card) ? before : screen;
    used.current = Date.now();
    if (screen.on === "nothing" && about === screen && "card" in before && move !== "speak") return setSaid("The watch's press came just after the glasses went dark, so it did nothing.");
    begin();
    const step = remote(about, { move, text }, talk);
    if (typeof step === "string") setSaid(step);
    else await take(step, text);
  }
  const latest = useRef(fromWatch);
  useEffect(() => {
    latest.current = fromWatch;
  });
  const heard = useRef(0); // the last press that counted
  const watchOn = !hidden && features.remote;
  useEffect(() => {
    if (!watchOn) return;
    let ended = false;
    void (async () => {
      while (!ended) {
        try {
          const press = await api.remote(heard.current, WAIT_S);
          if (ended) return;
          if (!press) continue;
          heard.current = press.id;
          await latest.current(press);
        } catch (caught) {
          if (ended) return;
          setProblem(`The watch is not heard. ${reason(caught)} Trying again.`);
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
      }
    })();
    return () => {
      ended = true;
    };
  }, [watchOn, api]);

  const listening = screen.on === "talk" || ("listening" in screen && Boolean(screen.listening));
  useEffect(() => {
    if (listening) field.current?.focus();
  }, [listening]);

  const page = pageOn(screen);
  const dictated = screen.on === "talk" && words.trim() ? { text: wrap(toAscii(words)).slice(-CARD_LINES).join("\n"), dim: false } : {};
  return (
    <section className="glasses" aria-label="Glasses">
      <Preview page={page && { ...page, ...dictated }} bar={barOn(screen)} />
      <div className="controls" role="group" aria-label="Controls">
        <button onClick={() => push("back")}>Back</button>
        {(!sideways || listening) && (
          <form className="say" onSubmit={(event) => { event.preventDefault(); speak(); }}>
            <input
              ref={field}
              aria-label="Say something"
              placeholder="Say something"
              value={words}
              maxLength={WORDS_MAX}
              autoComplete="off"
              enterKeyHint="send"
              onChange={(event) => {
                setWords(event.target.value);
                if (event.target.value.trim()) listen();
              }}
            />
            <button>Send</button>
          </form>
        )}
        <button onClick={() => push("choose")}>Choose</button>
        <button onClick={() => push("next")}>Next</button>
        {sideways && <button onClick={listen}>Say</button>}
      </div>
      <p role="status" className="hint">{said}</p>
      {problem && <p role="alert" className="problem">{problem}</p>}
    </section>
  );
}
