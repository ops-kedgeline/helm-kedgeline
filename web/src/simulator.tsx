import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { type Card, MESSAGE_MAX } from "../../shared/contract.ts";
import { type Api, type Hook, reason } from "./api.ts";
import { Entries } from "./log.tsx";
import { shrink } from "./photo.ts";
import { PhotoView } from "./photo-view.tsx";
import { DARK, type Look, type Press, type Report, type Screen, type Step, barOn, light, linesOn, open, past, press, secondsLit, timeUp, untilHalfHour } from "./practice.ts";
import { Preview } from "./preview.tsx";
import type { ServerState } from "./server-state.ts";
import { Composer, type Draft, GateResult } from "./composer.tsx";

const WAIT_S = 10;
const RETRY_MS = 5_000;
const SAMPLE = `{
  "title": "Build 42 passed",
  "action": "completed",
  "repository": { "name": "helm" }
}`;

interface Props {
  api: Api;
  server: ServerState;
  worn: boolean;
  setWorn: (worn: boolean) => void;
  draft: Draft | null;
  setDraft: (draft: Draft) => void;
}

/** Plays every part around the server, so that everything can be tried without glasses or agents. */
export function Simulator({ api, server, worn, setWorn, draft, setDraft }: Props) {
  const { refresh, log } = server;
  return (
    <>
      <div className="simulator">
        <div>
          <Glasses api={api} worn={worn} setWorn={setWorn} onDone={refresh} />
          <PhotoForm api={api} onDone={refresh} />
        </div>
        <div>
          <Composer api={api} draft={draft} setDraft={setDraft} onSent={refresh} />
          <Webhook api={api} onDone={refresh} />
        </div>
      </div>
      <section aria-labelledby="lately">
        <div className="section-head">
          <h2 id="lately">What happened</h2>
          <a href="#/log">Whole log</a>
        </div>
        {log ? <Entries entries={log.slice(0, 8)} api={api} server={server} /> : <p className="empty">{server.error ? "Not loaded." : "Loading the log."}</p>}
      </section>
    </>
  );
}

function Glasses({ api, worn, setWorn, onDone }: { api: Api; worn: boolean; setWorn: (worn: boolean) => void; onDone: () => Promise<unknown> }) {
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
    await api.drillEvent({ ...report, event_id: crypto.randomUUID() });
    void onDone();
  }, [api, onDone]);

  const show = useCallback(async (card: Card, look?: Look) => {
    await send({ type: "delivered", card_id: card.id });
    if (card.kind === "info") last.current = card;
    setSaid("");
    setScreen(light(card, look && past(look, card)));
  }, [send]);

  // While dark, wait for the next card, as the bridge does. A hidden page asks for nothing.
  const dark = worn && !hidden && screen.on === "nothing";
  const waiting = dark || (worn && !hidden && screen.on === "clock");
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

  /** Lights the time by itself, unless something else came up. */
  const strike = useCallback(async (asked: boolean) => {
    try {
      const watch = await api.drillWatch();
      if (asked || watch.show.chime) setScreen((now) => (now.on === "nothing" ? { on: "clock", watch } : now));
    } catch (caught) {
      setProblem(`The time could not be shown. ${reason(caught)}`);
    }
  }, [api]);

  useEffect(() => {
    if (!dark) return;
    const timer = setTimeout(() => void strike(false), untilHalfHour(new Date()) + 500);
    return () => clearTimeout(timer);
  }, [dark, strike]);

  const take = useCallback(async ({ screen: next, report, look, glance, last: again, said: spoken }: Step) => {
    setScreen(next);
    if (next.on === "talk") setWords("");
    try {
      if (spoken) {
        const text = words.trim();
        if (!text) return setSaid("Nothing was said, so nothing was sent.");
        await send({ type: "message", text, card_id: spoken.card?.id });
        setSaid("Sent to your agents.");
      }
      if (report) await send(report);
      if (look) {
        const lit = open(await api.drillWatch());
        return setScreen((now) => (now.on === "talk" ? { ...now, look: lit.look } : lit));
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

  async function charge(battery: number) {
    try {
      await send({ type: "status", battery });
      setSaid(`The battery is at ${battery}%.`);
    } catch (caught) {
      setProblem(`That did not reach the server. ${reason(caught)}`);
    }
  }

  function push(kind: Press) {
    setProblem("");
    setSaid("");
    void take(press(screen, kind));
  }

  const hint =
    said ? said
    : !worn ? "They are off. Put them on to receive what is sent, in place of the real glasses."
    : screen.on === "ask" ? "Press for the next answer, and then past the question. Hold to answer."
    : screen.on === "talk" ? "Listening. Press to send it, or press twice to drop it."
    : screen.on === "confirm" ? "Hold once more to send your answer."
    : screen.on === "card" ? "Press to go past it. Hold to reply."
    : screen.on === "clock" ? "The time, as at every full and half hour. Press for the rest."
    : screen.on === "bar" ? "Press again to go through what is waiting. Hold to start a message."
    : "Dark, and waiting. Press for the time, or hold to start a message.";
  return (
    <section className="practice" aria-labelledby="practice">
      <h2 id="practice">Practice glasses</h2>
      <Preview lines={worn ? linesOn(screen) : []} bar={worn ? barOn(screen) : []} />
      <p role="status" className="hint">{hint}</p>
      {worn && screen.on === "talk" && (
        <label className="field">{screen.card ? `Your reply to “${screen.card.text}”` : "Your message"}
          <input value={words} maxLength={MESSAGE_MAX} onChange={(e) => setWords(e.target.value)} autoFocus />
          <span className="hint">Type what you would say. The microphone comes with the real glasses.</span>
        </label>
      )}
      {worn ? (
        <>
          <div className="actions" role="group" aria-label="Button on the glasses">
            <button onClick={() => push("single")}>Press</button>
            <button onClick={() => push("long")}>Hold</button>
            <button onClick={() => push("double")}>Press twice</button>
          </div>
          <div className="actions" role="group" aria-label="Make something happen">
            <button disabled={screen.on !== "nothing"} onClick={() => {
              setSaid("");
              void strike(true);
            }}>Half-hour clock</button>
            {[15, 90].map((level) => <button key={level} onClick={() => void charge(level)}>Battery at {level}%</button>)}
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

function Webhook({ api, onDone }: { api: Api; onDone: () => Promise<unknown> }) {
  const [hooks, setHooks] = useState<Hook[] | null>(null);
  const [loadProblem, setLoadProblem] = useState("");
  const [chosen, setChosen] = useState("");
  const [body, setBody] = useState(SAMPLE);
  const { busy, result, problem, run } = useSend(onDone);
  useEffect(() => {
    let current = true;
    api.hooks().then(
      (list) => current && setHooks(list),
      (caught) => current && setLoadProblem(`The webhooks could not be loaded. ${reason(caught)}`),
    );
    return () => {
      current = false;
    };
  }, [api]);
  const hook = hooks?.find((one) => one.id === chosen) ?? hooks?.[0];

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        throw new Error("The request is not valid JSON.");
      }
      return api.drillHook(hook!.id, payload);
    });
  }

  return (
    <section aria-labelledby="webhook">
      <h2 id="webhook">Send a request to a webhook</h2>
      {loadProblem && <p role="alert" className="problem">{loadProblem}</p>}
      {hooks?.length === 0 && <p className="hint">You have no webhooks yet. Make one in the <a href="#/events">Event manager</a>.</p>}
      {hook && (
        <form onSubmit={submit}>
          <label className="field">Webhook
            <select value={hook.id} onChange={(e) => setChosen(e.target.value)}>
              {hooks!.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
            </select>
          </label>
          <label className="field">Request (JSON)
            <textarea className="code" rows={5} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
          </label>
          <button className="primary" disabled={busy}>{busy ? "Sending" : "Send request"}</button>
        </form>
      )}
      <Result result={result} problem={problem} />
    </section>
  );
}

function PhotoForm({ api, onDone }: { api: Api; onDone: () => Promise<unknown> }) {
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [round, setRound] = useState(0); // a new one empties the file field
  const { busy, result, problem, run } = useSend(onDone);

  function submit(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const { id } = await api.sendPhoto({ image: await shrink(file!), note: note.trim() || null });
      setShown(id);
      setFile(null);
      setNote("");
      setRound((n) => n + 1);
    });
  }

  return (
    <section aria-labelledby="photo">
      <h2 id="photo">Send a photo</h2>
      <p className="hint">Stands in for the glasses' camera: the photo is made as small as theirs. Then ask your agent to look at your latest photo. The newest 20 are kept.</p>
      <form onSubmit={submit}>
        <label className="field">Picture
          <input key={round} type="file" accept="image/*" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </label>
        <label className="field">Note (optional)
          <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="What is this?" />
        </label>
        <button className="primary" disabled={busy || !file}>{busy ? "Sending" : "Send photo"}</button>
      </form>
      <Result result={result} problem={problem} />
      {shown && <PhotoView key={shown} api={api} id={shown} onDeleted={() => {
        setShown(null);
        void onDone();
      }} />}
    </section>
  );
}

/** One request at a time, with what came of it. */
function useSend(onDone: () => Promise<unknown>) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Card | "Sent." | null>(null);
  const [problem, setProblem] = useState("");
  async function run(send: () => Promise<unknown>) {
    setBusy(true);
    setResult(null);
    setProblem("");
    try {
      const reply = await send();
      setResult(typeof reply === "object" && reply && "gate_reason" in reply ? (reply as Card) : "Sent.");
      void onDone();
    } catch (caught) {
      setProblem(`Not sent. ${reason(caught)}`);
    }
    setBusy(false);
  }
  return { busy, result, problem, run };
}

function Result({ result, problem }: { result: Card | "Sent." | null; problem: string }) {
  return (
    <>
      <div role="status" className="result">{result === "Sent." ? <p>Sent.</p> : result && <GateResult card={result} />}</div>
      {problem && <p role="alert" className="problem">{problem}</p>}
    </>
  );
}
