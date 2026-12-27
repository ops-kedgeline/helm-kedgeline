import { useCallback, useEffect, useState } from "react";
import { FEATURES, type Feature, type Features } from "../../shared/contract.ts";
import { type Api, type ServerStatus, reason } from "./api.ts";
import { FEATURE_NAMES } from "./format.ts";

export const FEATURES_KEY = "helm.features";

/** What is switched on, as the server last said. Kept in the browser for while the server is off. */
export function useFeatures(status: ServerStatus | null): [Features, (features: Features) => void] {
  const [features, setFeatures] = useState<Features>(() => {
    try {
      return { ...FEATURES, ...JSON.parse(localStorage.getItem(FEATURES_KEY) ?? "{}") };
    } catch {
      return FEATURES; // storage blocked or damaged
    }
  });
  const keep = useCallback((fresh: Features) => {
    setFeatures(fresh);
    try {
      localStorage.setItem(FEATURES_KEY, JSON.stringify(fresh));
    } catch {
      // Storage blocked: works until the tab closes.
    }
  }, []);
  const fresh = status?.features;
  useEffect(() => {
    if (fresh) keep(fresh);
  }, [fresh, keep]);
  return [features, keep];
}

const ABOUT: Record<Feature, string> = {
  agents: "Claude and other agents can ask you questions and send cards. Off: they are turned away.",
  talk: "Hold the button to say something to your agents, or to reply to a card. Off: a hold does nothing.",
  webhooks: "Other services can send cards. Off: their requests are refused, and nothing is kept.",
  gate: "Your own rules, quiet hours and hourly limit. Off: questions and urgent cards light up, at most 12 an hour, and the rest waits.",
  drills: "Practise with glasses in the browser, and set off events.",
  studio: "Write a card, see it as the glasses will, and send it.",
  billing: "What hosting costs, from each provider.",
};

interface Props {
  api: Api;
  features: Features;
  setFeatures: (features: Features) => void;
  onDone: () => Promise<unknown>;
}

/** One switch for each feature. It works at once, without a save button. */
export function FeatureList({ api, features, setFeatures, onDone }: Props) {
  const [busy, setBusy] = useState<Feature | null>(null);
  const [problem, setProblem] = useState("");

  async function flip(feature: Feature) {
    setBusy(feature);
    setProblem("");
    try {
      setFeatures(await api.setFeature(feature, !features[feature]));
      void onDone(); // also drops an older reply that is still on its way
    } catch (caught) {
      setProblem(`${FEATURE_NAMES[feature]} was not switched. ${reason(caught)}`);
    }
    setBusy(null);
  }

  return (
    <>
      <p className="hint">The time on the glasses is always there. Take aboard only what you use. What is off leaves the menu, and your settings are kept for later.</p>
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
                disabled={busy !== null}
                onChange={() => void flip(feature)}
              />
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}
