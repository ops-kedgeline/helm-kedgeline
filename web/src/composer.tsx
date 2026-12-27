import { type FormEvent, useRef, useState } from "react";
import { ASK_LINES, CARD_LINES, type Card, type Kind, OPTION_MAX, type Urgency } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { gateReason } from "./format.ts";
import { Preview } from "./preview.tsx";
import { askLines, cardLines, confirmLines, linesNeeded, optionsProblem, replacedCount } from "./render.ts";

export interface Draft {
  kind: Kind;
  text: string;
  options: string[];
  confirm: boolean;
  urgency: Urgency;
  source: string;
}

const EMPTY_DRAFT: Draft = { kind: "info", text: "", options: ["Yes", "No"], confirm: false, urgency: "normal", source: "simulator" };
const EXAMPLES: [string, Partial<Draft>][] = [
  ["Card", { text: "Build 42 passed. 0 errors" }],
  ["Urgent card", { text: "Site is down since 9:40", urgency: "high" }],
  ["Question", { kind: "ask", text: "Build 42 passed. Ship it?", options: ["Ship it", "Wait"] }],
  ["Question to confirm", { kind: "ask", text: "Delete the old backups?", options: ["Delete", "Keep"], confirm: true }],
];

const lineCount = (n: number) => `${n} ${n === 1 ? "line" : "lines"}`;

interface Props {
  api: Api;
  draft: Draft | null; // null = not started
  setDraft: (draft: Draft) => void;
  onSent: () => Promise<unknown>;
}

/** Writes a card or question, shows it as the glasses will, and sends it. */
export function Composer({ api, draft: started, setDraft, onSent }: Props) {
  const draft = started ?? EMPTY_DRAFT;
  const [shown, setShown] = useState(0); // which option, or options.length for the confirm screen
  const [sent, setSent] = useState<Card | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  // The same draft keeps its key until it gets through, so a retry cannot send it twice.
  const attempt = useRef({ content: "", key: "" });

  const ask = draft.kind === "ask";
  const needed = linesNeeded(draft.text);
  const room = ask ? ASK_LINES : CARD_LINES;
  const refused = ask ? (needed > ASK_LINES ? `Will be refused: the question needs ${lineCount(needed)} and ${ASK_LINES} fit.` : optionsProblem(draft.options)) : null;
  const replaced = replacedCount(draft.text) + (ask ? replacedCount(draft.options.join("")) : 0);
  const confirming = ask && draft.confirm && shown >= draft.options.length;
  const option = draft.options[Math.min(shown, draft.options.length - 1)];
  const lines = needed === 0 ? [] : !ask ? cardLines(draft.text) : confirming ? confirmLines(draft.options[0]) : askLines(draft.text, option);

  const change = (part: Partial<Draft>) => {
    setSent(null);
    setProblem("");
    setDraft({ ...draft, ...part });
  };
  const setOption = (index: number, value: string) => {
    setShown(index);
    change({ options: draft.options.map((old, i) => (i === index ? value : old)) });
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const source = draft.source.trim();
    const content = JSON.stringify(draft);
    if (attempt.current.content !== content) attempt.current = { content, key: crypto.randomUUID() };
    const { key } = attempt.current;
    setBusy(true);
    setSent(null);
    setProblem("");
    try {
      setSent(
        ask
          ? await api.createAsk({ question: draft.text, options: draft.options.map((o) => o.trim()), source, urgency: draft.urgency, confirm: draft.confirm, idempotency_key: key })
          : await api.createCard({ text: draft.text, source, urgency: draft.urgency, dedupe_key: key }),
      );
      attempt.current = { content: "", key: "" };
      void onSent();
    } catch (caught) {
      setProblem(`Not sent. ${reason(caught)}`);
    }
    setBusy(false);
  }

  return (
    <section className="composer" aria-labelledby="compose">
      <h2 id="compose">Send a card or question</h2>
      <div className="actions" role="group" aria-label="Start from an example">
        <span className="hint">Examples:</span>
        {EXAMPLES.map(([name, example]) => (
          <button key={name} type="button" className="quiet" onClick={() => {
            setShown(0);
            change({ ...EMPTY_DRAFT, ...example });
          }}>{name}</button>
        ))}
      </div>
      <form onSubmit={submit}>
        <fieldset className="segments">
          <legend className="hidden">Kind of card</legend>
          <Choice name="kind" checked={!ask} onSelect={() => change({ kind: "info" })}>Card</Choice>
          <Choice name="kind" checked={ask} onSelect={() => change({ kind: "ask" })}>Question</Choice>
        </fieldset>

        <label className="field">
          {ask ? "Question" : "Text"}
          <textarea rows={3} value={draft.text} onChange={(e) => change({ text: e.target.value })} aria-describedby="text-advice" />
        </label>
        <div id="text-advice" aria-live="polite" className="advice">
          {!refused && <p>{needed > room ? `Cut: this needs ${lineCount(needed)} and ${room} fit. The full text stays in the log.` : `${lineCount(needed)} of ${room}`}</p>}
          {refused && needed > 0 && <p className="problem">{refused}</p>}
          {replaced > 0 && <p>{replaced === 1 ? "1 character is" : `${replaced} characters are`} not in the glasses' font and will show as “?”.</p>}
        </div>

        {ask && (
          <fieldset className="options">
            <legend>Options, up to {OPTION_MAX} characters each</legend>
            {draft.options.map((value, index) => (
              <div key={index}>
                <input aria-label={`Option ${index + 1}`} value={value} onFocus={() => setShown(index)} onChange={(e) => setOption(index, e.target.value)} />
                {index === 2 && <button type="button" className="quiet" onClick={() => {
                  setShown(0);
                  change({ options: draft.options.slice(0, 2) });
                }}>Remove</button>}
              </div>
            ))}
            {draft.options.length < 3 && <button type="button" className="quiet" onClick={() => change({ options: [...draft.options, ""] })}>Add a third option</button>}
            <label className="check">
              <input type="checkbox" checked={draft.confirm} onChange={(e) => {
                setShown(0);
                change({ confirm: e.target.checked });
              }} />
              Needs a second long press to confirm
            </label>
          </fieldset>
        )}

        <fieldset className="segments">
          <legend>Urgency</legend>
          {(["low", "normal", "high"] as const).map((value) => (
            <Choice key={value} name="urgency" checked={draft.urgency === value} onSelect={() => change({ urgency: value })}>
              {value[0].toUpperCase() + value.slice(1)}
            </Choice>
          ))}
        </fieldset>

        <label className="field">
          Source
          <input value={draft.source} onChange={(e) => change({ source: e.target.value })} aria-describedby="source-hint" />
        </label>
        <p id="source-hint" className="hint">Rules in the Event manager can match on this.</p>

        <button className="primary" disabled={busy || needed === 0 || refused !== null || !draft.source.trim()}>{busy ? "Sending" : "Send"}</button>
        <div role="status" className="result">{sent && <GateResult card={sent} />}</div>
        {problem && <p role="alert" className="problem">{problem}</p>}
      </form>

      {needed > 0 && <div className="stage">
        <Preview lines={lines} />
        {ask && (
          <div className="segments" role="group" aria-label="Screen to preview">
            {draft.options.map((value, index) => (
              <button key={index} type="button" aria-pressed={shown === index} onClick={() => setShown(index)}>{value.trim() || `Option ${index + 1}`}</button>
            ))}
            {draft.confirm && (
              <button type="button" aria-pressed={confirming} onClick={() => setShown(draft.options.length)}>Confirm</button>
            )}
          </div>
        )}
      </div>}
    </section>
  );
}

function Choice({ name, checked, onSelect, children }: { name: string; checked: boolean; onSelect: () => void; children: string }) {
  return (
    <label>
      <input type="radio" name={name} checked={checked} onChange={onSelect} />
      <span>{children}</span>
    </label>
  );
}

export function GateResult({ card }: { card: Card }) {
  const what =
    card.status === "queued" ? "On its way to the glasses."
    : card.status === "held" ? "Held until you next press the button on the glasses."
    : card.status === "dropped" ? "Dropped. It will not reach the glasses."
    : "Sent.";
  return (
    <>
      <p>{what}</p>
      <p className="hint">Why: {gateReason(card)}</p>
    </>
  );
}
