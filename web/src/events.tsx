import { useState } from "react";
import { FEATURES, type Feature, WAKE_WORD } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { FEATURE_NAMES } from "./format.ts";
import { Hooks, type NewHookUrl } from "./hooks.tsx";
import { Limits, type LimitsDraft } from "./limits.tsx";
import type { ServerState } from "./server-state.ts";

const ABOUT: Record<Feature, string> = {
  agents: `Claude and other agents can ask you questions, send cards, and hear you: hold the button and start with “${WAKE_WORD}”, or hold on a card to reply. Off: they are turned away, and nobody hears you.`,
  webhooks: "Other services can send cards. Off: their requests are refused, and nothing is kept.",
  todo: "Hold the button and say “todo” to go through your list on the glasses. Agents can add to it and mark things done. Off: the list is kept, but out of reach.",
  helper: "Answers what you say, in place of other agents. Works only while Agents is on. Your words, and the card or list you were at, are sent to DeepSeek. It uses only their cheapest model, and stops for the day at a set limit.",
  taps: "Tap the side of the glasses once, twice or three times. You choose what each does under Glasses. Off: taps do nothing. A knock can count as a tap, and each one that lights the screen for 4 seconds takes a little battery.",
};

interface Props {
  api: Api;
  server: ServerState;
  now: number;
  draft: LimitsDraft | null;
  setDraft: (draft: LimitsDraft | null) => void;
  newHook: NewHookUrl | null;
  setNewHook: (created: NewHookUrl | null) => void;
}

/** Everything about what reaches the glasses: who may send, when it may light up, and the webhooks. */
export function Events({ api, server, now, draft, setDraft, newHook, setNewHook }: Props) {
  const features = server.status?.features;
  return (
    <>
      <section aria-labelledby="who">
        <h2 id="who">Who can reach you</h2>
        {features ? <Switches api={api} features={features} onDone={server.refresh} /> : !server.error && <p className="empty">Loading.</p>}
      </section>
      <Limits api={api} draft={draft} setDraft={setDraft} />
      {features?.webhooks && <Hooks api={api} now={now} created={newHook} setCreated={setNewHook} />}
    </>
  );
}

/** They work at once, without a save button. */
function Switches({ api, features, onDone }: { api: Api; features: Record<Feature, boolean>; onDone: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  async function flip(feature: Feature) {
    setBusy(true);
    setProblem("");
    try {
      await api.setFeature(feature, !features[feature]);
      await onDone();
    } catch (caught) {
      setProblem(`${FEATURE_NAMES[feature]} was not switched. ${reason(caught)}`);
    }
    setBusy(false);
  }

  return (
    <>
      {problem && <p role="alert" className="problem">{problem}</p>}
      <ul className="list switches">
        {(Object.keys(FEATURES) as Feature[]).map((feature) => (
          <li key={feature}>
            <label>
              <span>
                <strong>{FEATURE_NAMES[feature]}</strong>
                <span id={`about-${feature}`}>{ABOUT[feature]}</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-label={FEATURE_NAMES[feature]}
                aria-describedby={`about-${feature}`}
                checked={features[feature]}
                disabled={busy}
                onChange={() => void flip(feature)}
              />
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
