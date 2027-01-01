import { useState } from "react";
import type { Feature } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { FEATURE_NAMES } from "./format.ts";
import type { ServerState } from "./server-state.ts";

const ABOUT: Record<Feature, string> = {
  search: "Ask anything, and a short answer from the web lights up",
  todo: "Your to-do list, and changing it by voice",
  calendar: "Today and tomorrow from your iCloud calendars",
  clock: "The time lights up every full and half hour",
  remote: "Shortcuts on your watch press the buttons",
  agents: "Agents can send cards, ask you and hear you",
};

/** The page with a switch for everything the glasses can do. They work at once. */
export function Options({ api, server }: { api: Api; server: ServerState }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const features = server.status?.features;
  if (!features) return <p className="empty">{server.error ? "The server did not say what is on." : "Loading."}</p>;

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
    <div className="switches">
      {(Object.keys(FEATURE_NAMES) as Feature[]).map((feature) => (
        <button key={feature} role="switch" aria-checked={features[feature]} aria-label={FEATURE_NAMES[feature]} aria-describedby={`about-${feature}`} disabled={busy} onClick={() => void flip(feature, !features[feature])}>
          <strong>{FEATURE_NAMES[feature]}</strong>
          <small id={`about-${feature}`}>{ABOUT[feature]}</small>
          <span>{features[feature] ? "On" : "Off"}</span>
        </button>
      ))}
      {problem && <p role="alert" className="problem">{problem}</p>}
    </div>
  );
}
