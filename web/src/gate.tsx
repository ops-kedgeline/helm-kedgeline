import { type FormEvent, useEffect, useRef, useState } from "react";
import type { GateSettings, Rule, Urgency } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";

export interface GateDraft {
  saved: GateSettings;
  now: GateSettings;
}

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const ZONES = [...new Set([HERE, "UTC", ...Intl.supportedValuesOf("timeZone")])].sort();

/** Empty boxes mean "any", which the contract writes as a missing field. */
function cleaned(settings: GateSettings): GateSettings {
  return {
    ...settings,
    rules: settings.rules.map((rule) => {
      const clean: Rule = { action: rule.action };
      if (rule.source?.trim()) clean.source = rule.source.trim();
      if (rule.urgency) clean.urgency = rule.urgency;
      if (rule.contains?.trim()) clean.contains = rule.contains.trim();
      return clean;
    }),
  };
}

function problemWith({ quiet, max_now_per_hour: max }: GateSettings): string | null {
  if (quiet && (!quiet.start || !quiet.end)) return "Give quiet hours a start and an end.";
  if (quiet && quiet.start === quiet.end) return "Quiet hours start and end at the same time.";
  if (!Number.isInteger(max) || max < 0) return "The hourly limit must be a whole number, 0 or more.";
  return null;
}

interface Props {
  api: Api;
  draft: GateDraft | null;
  setDraft: (draft: GateDraft | null) => void;
}

export function Gate({ api, draft, setDraft }: Props) {
  const [problem, setProblem] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const changed = draft !== null && JSON.stringify(cleaned(draft.now)) !== JSON.stringify(cleaned(draft.saved));

  // Unsaved edits survive a visit to another screen; otherwise load afresh.
  const keep = useRef(changed);
  useEffect(() => {
    if (keep.current && round === 0) return;
    let current = true;
    api.gate().then(
      (settings) => current && setDraft({ saved: settings, now: settings }),
      (caught) => current && setProblem(reason(caught)),
    );
    return () => {
      current = false;
    };
  }, [api, round, setDraft]);

  if (!draft) {
    return problem ? (
      <p role="alert" className="problem">
        The rules could not be loaded. {problem}{" "}
        <button className="quiet" onClick={() => {
          setProblem("");
          setRound(round + 1);
        }}>Try again</button>
      </p>
    ) : (
      <p className="empty">Loading rules.</p>
    );
  }

  const settings = draft.now;
  const change = (part: Partial<GateSettings>) => {
    setSaved(false);
    setProblem("");
    setDraft({ ...draft, now: { ...settings, ...part } });
  };
  const setRule = (index: number, part: Partial<Rule>) => change({ rules: settings.rules.map((rule, i) => (i === index ? { ...rule, ...part } : rule)) });
  const move = (index: number, by: number) => {
    const rules = [...settings.rules];
    [rules[index], rules[index + by]] = [rules[index + by], rules[index]];
    change({ rules });
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const wrong = problemWith(settings);
    if (wrong) return setProblem(wrong);
    setBusy(true);
    setProblem("");
    try {
      const result = await api.saveGate(cleaned(settings));
      setDraft({ saved: result, now: result });
      setSaved(true);
    } catch (caught) {
      setProblem(`Not saved. ${reason(caught)}`);
    }
    setBusy(false);
  }

  const catchAll = settings.rules.findIndex((rule) => !rule.source?.trim() && !rule.urgency && !rule.contains?.trim());

  return (
    <form onSubmit={submit} noValidate>
      <section aria-labelledby="rules">
        <h2 id="rules">Rules</h2>
        <p className="hint">The first rule that matches decides. If none does, questions and high urgency are shown now and the rest is held. Questions are never dropped, only held.</p>
        {settings.rules.length === 0 && <p className="empty">No rules yet.</p>}
        <ol className="list rules">
          {settings.rules.map((rule, index) => (
            <li key={index}>
              <fieldset className="rule">
                <legend>Rule {index + 1}</legend>
                <label className="field">Source<input value={rule.source ?? ""} placeholder="any" onChange={(e) => setRule(index, { source: e.target.value })} /></label>
                <label className="field">Contains<input value={rule.contains ?? ""} placeholder="any text" onChange={(e) => setRule(index, { contains: e.target.value })} /></label>
                <label className="field">Urgency
                  <select value={rule.urgency ?? ""} onChange={(e) => setRule(index, { urgency: (e.target.value || undefined) as Urgency | undefined })}>
                    <option value="">any</option><option value="low">low</option><option value="normal">normal</option><option value="high">high</option>
                  </select>
                </label>
                <label className="field">Then
                  <select value={rule.action} onChange={(e) => setRule(index, { action: e.target.value as Rule["action"] })}>
                    <option value="now">show now</option><option value="hold">hold</option><option value="drop">drop</option>
                  </select>
                </label>
                <div className="rule-buttons">
                  <button type="button" className="quiet" aria-label={`Move rule ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>Up</button>
                  <button type="button" className="quiet" aria-label={`Move rule ${index + 1} down`} disabled={index === settings.rules.length - 1} onClick={() => move(index, 1)}>Down</button>
                  <button type="button" className="quiet" aria-label={`Remove rule ${index + 1}`} onClick={() => change({ rules: settings.rules.filter((_, i) => i !== index) })}>Remove</button>
                </div>
              </fieldset>
              {index === catchAll && (
                <p className="hint">Matches everything{index < settings.rules.length - 1 && ", so the rules below it never run"}.</p>
              )}
            </li>
          ))}
        </ol>
        <button type="button" onClick={() => change({ rules: [...settings.rules, { action: "hold" }] })}>Add a rule</button>
      </section>

      <section aria-labelledby="limits">
        <h2 id="limits">Limits</h2>
        <p className="hint">High-urgency questions ignore both. Anything else over a limit is held.</p>
        <label className="check">
          <input type="checkbox" checked={settings.quiet !== null} onChange={(e) => change({ quiet: e.target.checked ? { start: "22:00", end: "07:00", timezone: HERE } : null })} />
          Quiet hours
        </label>
        {settings.quiet && (
          <div className="fields">
            <label className="field">From<input type="time" value={settings.quiet.start} onChange={(e) => change({ quiet: { ...settings.quiet!, start: e.target.value } })} /></label>
            <label className="field">Until<input type="time" value={settings.quiet.end} onChange={(e) => change({ quiet: { ...settings.quiet!, end: e.target.value } })} /></label>
            <label className="field">Timezone
              <select value={settings.quiet.timezone} onChange={(e) => change({ quiet: { ...settings.quiet!, timezone: e.target.value } })}>
                {!ZONES.includes(settings.quiet.timezone) && <option>{settings.quiet.timezone}</option>}
                {ZONES.map((zone) => <option key={zone}>{zone}</option>)}
              </select>
            </label>
          </div>
        )}
        <label className="field short">Most cards shown per hour
          <input type="number" min={0} step={1} inputMode="numeric" value={Number.isNaN(settings.max_now_per_hour) ? "" : settings.max_now_per_hour} onChange={(e) => change({ max_now_per_hour: e.target.valueAsNumber })} />
        </label>
      </section>

      <div className="save">
        <button className="primary" disabled={busy || !changed}>{busy ? "Saving" : "Save"}</button>
        {changed && !busy && <button type="button" onClick={() => {
          setProblem("");
          setDraft({ ...draft, now: draft.saved });
        }}>Undo changes</button>}
        <span role="status">{changed ? "Not saved yet" : saved ? "Saved" : ""}</span>
      </div>
      {problem && <p role="alert" className="problem">{problem}</p>}
    </form>
  );
}
