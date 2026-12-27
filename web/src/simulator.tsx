import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { CONTROLS_DEFAULT, type Card, type Controls, type Features, INPUTS, type Input, MESSAGE_MAX, type Move, TODO_MAX, type Todo, WAKE_WORD, inputFor, isTap } from "../../shared/contract.ts";
import { type Api, type Hook, reason } from "./api.ts";
import { INPUT_NAMES } from "./format.ts";
import { Entries } from "./log.tsx";
import { shrink } from "./photo.ts";
import { PhotoView } from "./photo-view.tsx";
import { DARK, type Look, type Report, type Screen, type Step, barOn, light, linesOn, open, past, press, pressOf, secondsLit, shown, timeUp, untilHalfHour } from "./practice.ts";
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
  const features = server.status?.features;
  return (
    <>
      <div className="simulator">
        <div>
          <Glasses api={api} features={features} controls={server.status?.controls} worn={worn} setWorn={setWorn} onDone={refresh} />
          {features?.todo && <TodoList api={api} changed={log?.find((entry) => entry.what === "todo")?.id} onDone={refresh} />}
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

function Glasses({ api, features, controls = CONTROLS_DEFAULT, worn, setWorn, onDone }: { api: Api; features?: Features; controls?: Controls; worn: boolean; setWorn: (worn: boolean) => void; onDone: () => Promise<unknown> }) {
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
    setScreen((now) => light(card, look ? past(look, card) : now.on === "wait" ? shown(now.look) : undefined));
  }, [send]);

  // While dark or waiting for an answer, ask for the next card, as the bridge does. A hidden page asks for nothing.
  const dark = worn && !hidden && screen.on === "nothing";
  const waiting = dark || (worn && !hidden && (screen.on === "clock" || screen.on === "wait"));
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
        const lit = open(await api.drillWatch());
        return setScreen((now) => ((now.on === "talk" || now.on === "wait") && lit.look.watch.talk ? { ...now, look: lit.look } : lit));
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

  function push(input: Input) {
    const kind = pressOf(screen, input, controls);
    if (!kind) return;
    setProblem("");
    setSaid("");
    void take(press(screen, kind, talk));
  }

  const { agents = true, todo = false } = features ?? {};
  const talk = agents || todo;
  /** "Hold to reply.", or nothing when no press or tap does that. */
  const can = (move: Move, words: string, on = true) => {
    const input = inputFor(controls, move);
    return on && input ? ` ${INPUT_NAMES[input]} ${words}` : "";
  };
  const back = inputFor(controls, "back");
  const topic = screen.on === "talk" ? screen.from : undefined;
  const hint =
    said ? said
    : !worn ? "They are off. Put them on to receive what is sent, in place of the real glasses."
    : screen.on === "ask" ? `${can("next", "for the next answer, and then past the question.")}${can("speak", "to answer.")}`
    : screen.on === "talk" ? `Listening. ${INPUT_NAMES[inputFor(controls, "next", "speak") ?? "press"]} to send it${back ? `, or ${INPUT_NAMES[back].toLowerCase()} to go back` : ""}.`
    : screen.on === "confirm" ? `${can("speak", "once more to send your answer.")}${can("next", "to go back to the question.")}`
    : screen.on === "wait" ? "Waiting for an answer."
    : screen.on === "card" ? `${can("next", "to go past it.")}${can("speak", "to reply.", agents)}`
    : screen.on === "note" ? `${can("next", "to go past it.")}${can("speak", "to speak again.", talk)}`
    : screen.on === "todo" ? `${can("next", "to scroll.", screen.pages.length > 1)}${can("back", "to leave.")}${can("speak", "to tell your agents what to change.", agents)}`
    : screen.on === "clock" ? `The time, as at every full and half hour.${can("next", "for the rest.")}`
    : screen.on === "bar" ? `${can("next", "again to go through what is waiting.")}${can("speak", "to speak.", talk)}`
    : `Dark, and waiting. Press for the time.${can("speak", "to speak.", talk)}`;
  const say = [agents && `“${WAKE_WORD}” and then your message`, todo && "“todo” for your list"].filter(Boolean).join(", or ");
  return (
    <section className="practice" aria-labelledby="practice">
      <h2 id="practice">Practice glasses</h2>
      <Preview lines={worn ? linesOn(screen, controls) : []} bar={worn ? barOn(screen) : []} />
      <p role="status" className="hint">{hint.trim()}</p>
      {worn && screen.on === "talk" && (
        <label className="field">{topic?.on === "card" ? `Your reply to “${topic.card.text}”` : topic?.on === "todo" ? "About your list" : "Your message"}
          <input value={words} maxLength={MESSAGE_MAX} onChange={(e) => setWords(e.target.value)} autoFocus />
          <span className="hint">Type {topic?.on === "card" || topic?.on === "todo" ? "what you would say" : say}. The microphone comes with the real glasses.</span>
        </label>
      )}
      {worn ? (
        <>
          <div className="actions" role="group" aria-label="Button on the glasses">
            {INPUTS.filter((input) => !isTap(input)).map((input) => <button key={input} onClick={() => push(input)}>{INPUT_NAMES[input]}</button>)}
          </div>
          {features?.taps && (
            <div className="actions" role="group" aria-label="Taps on the frame">
              {INPUTS.filter(isTap).map((input) => <button key={input} onClick={() => push(input)}>{INPUT_NAMES[input]}</button>)}
            </div>
          )}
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

/** `changed` is new whenever the log tells of a change, also by an agent. */
function TodoList({ api, changed, onDone }: { api: Api; changed?: string; onDone: () => Promise<unknown> }) {
  const [list, setList] = useState<Todo[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let current = true;
    api.todos().then(
      (todos) => current && setList(todos),
      (caught) => current && setProblem(`The list could not be loaded. ${reason(caught)}`),
    );
    return () => {
      current = false;
    };
  }, [api, changed]);

  async function change(what: { add: string[] } | { remove: string[] }) {
    setBusy(true);
    setProblem("");
    try {
      setList(await api.todos(what));
      if ("add" in what) setText("");
      else heading.current?.focus(); // the button is gone
      void onDone();
    } catch (caught) {
      setProblem(`Not changed. ${reason(caught)}`);
    }
    setBusy(false);
  }

  return (
    <section aria-labelledby="todos">
      <h2 id="todos" ref={heading} tabIndex={-1}>To-do list</h2>
      {list?.length === 0 && <p className="hint">Nothing to do.</p>}
      <ul className="list">
        {list?.map((todo) => (
          <li key={todo.id} className="row">
            <span className="row-text">{todo.text}</span>
            <span className="row-status"><button className="quiet" disabled={busy} aria-label={`Done: ${todo.text}`} onClick={() => void change({ remove: [todo.id] })}>Done</button></span>
          </li>
        ))}
      </ul>
      <form onSubmit={(event) => {
        event.preventDefault();
        void change({ add: [text] });
      }}>
        <label className="field">New item
          <input value={text} maxLength={TODO_MAX} onChange={(e) => setText(e.target.value)} />
        </label>
        <button disabled={busy || !text.trim()}>Add</button>
      </form>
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
