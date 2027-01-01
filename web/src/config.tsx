import { useState } from "react";
import { type Feature, WAKE_WORD } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { FEATURE_NAMES } from "./format.ts";
import type { ServerState } from "./server-state.ts";

const ABOUT: [Feature, string][] = [
  ["todo", "Choose it at the wheel on the glasses, or say “todo”, to see your list. Off: the list is kept, but out of reach."],
  ["search", "Ask anything, and one short answer from the web lights up. Your question goes to Tavily, which finds the pages, and to DeepSeek's cheapest model, which writes the answer. It stops for the day at a set limit."],
  ["calendar", "Choose it at the wheel, or say “today”, to see what is left of today, and then tomorrow, from your iCloud calendars. Helm only reads them. If you speak about it, the events go to your agent."],
  ["helper", "Answers what you say, in place of other agents. Works only while Agents is on. Your words, and the card or list you were at, are sent to DeepSeek. It uses only their cheapest model, and stops for the day at a set limit."],
  ["agents", `Claude and other agents can send cards, ask you questions, and hear you: choose them at the wheel, start with “${WAKE_WORD}”, or reply to a card. Off: they are turned away, and nobody hears you.`],
  ["remote", "Next, Back, Choose and Speak from shortcuts on your watch. For now they move the practice glasses, while the Simulator is in view."],
  ["taps", "Tap the side of the glasses once, twice or three times. You choose what each does under Glasses. A knock can count as a tap."],
];

/** What may reach the glasses. The switches work at once, without a save button. */
export function Config({ api, server }: { api: Api; server: ServerState }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const features = server.status?.features;
  if (!features) return server.error ? null : <p className="empty">Loading.</p>;

  async function flip(feature: Feature, on: boolean) {
    setBusy(true);
    setProblem("");
    try {
      await api.setFeature(feature, on);
      await server.refresh();
    } catch (caught) {
      setProblem(`${FEATURE_NAMES[feature]} was not switched. ${reason(caught)}`);
    }
    setBusy(false);
  }

  return (
    <>
      {problem && <p role="alert" className="problem">{problem}</p>}
      <ul className="list switches">
        {ABOUT.map(([feature, about]) => (
          <li key={feature}>
            <label>
              <span>
                <strong>{FEATURE_NAMES[feature]}</strong>
                <span id={`about-${feature}`}>{about}</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                aria-label={FEATURE_NAMES[feature]}
                aria-describedby={`about-${feature}`}
                checked={features[feature]}
                disabled={busy}
                onChange={() => void flip(feature, !features[feature])}
              />
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
