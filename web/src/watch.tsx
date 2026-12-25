import { type FormEvent, useEffect, useState } from "react";
import { type Watch, type WatchSettings, offsetMinutes, watchLines } from "../../shared/contract.ts";
import { type Api, reason } from "./api.ts";
import { Preview } from "./preview.tsx";
import { HERE, ZoneField } from "./zone-field.tsx";

const ROWS: [keyof WatchSettings & ("time" | "date" | "battery" | "waiting"), string][] = [
  ["time", "Time"],
  ["date", "Date"],
  ["battery", "Battery"],
  ["waiting", "Questions and cards waiting"],
];

/** What a press on the dark glasses shows, with a picture of it right now. */
export function WatchScreen({ api, now }: { api: Api; now: number }) {
  const [saved, setSaved] = useState<WatchSettings | null>(null);
  const [show, setShow] = useState<WatchSettings | null>(null);
  const [current, setCurrent] = useState<Watch | null>(null); // for the real counts and battery
  const [problem, setProblem] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let wanted = true;
    api.drillWatch().then(
      (watch) => {
        if (!wanted) return;
        setCurrent(watch);
        setSaved(watch.show);
        setShow(watch.show);
      },
      (caught) => wanted && setProblem(reason(caught)),
    );
    return () => {
      wanted = false;
    };
  }, [api, round]);

  if (!show || !current) {
    return problem ? (
      <p role="alert" className="problem">
        The watch could not be loaded. {problem}{" "}
        <button className="quiet" onClick={() => {
          setProblem("");
          setRound(round + 1);
        }}>Try again</button>
      </p>
    ) : (
      <p className="empty">Loading the watch.</p>
    );
  }

  const changed = JSON.stringify(show) !== JSON.stringify(saved);
  const change = (part: Partial<WatchSettings>) => {
    setDone(false);
    setProblem("");
    setShow({ ...show, ...part });
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ROWS.some(([name]) => show![name])) return setProblem("Choose at least one thing to show.");
    setBusy(true);
    setProblem("");
    try {
      const result = await api.saveWatch(show!);
      setSaved(result);
      setShow(result);
      setDone(true);
    } catch (caught) {
      setProblem(`Not saved. ${reason(caught)}`);
    }
    setBusy(false);
  }

  const lines = watchLines({ ...current, show, utc: Math.floor(now / 1000), offset_min: offsetMinutes(show.timezone, new Date(now)), battery: current.battery ?? 100 });
  return (
    <div className="studio">
      <form onSubmit={submit} noValidate>
        <p className="hint">Press the button while the glasses are dark, and this lights up for 4 seconds. Press again to see what is waiting. The glasses stay dark otherwise, to save the battery.</p>
        <fieldset className="options">
          <legend>Show</legend>
          {ROWS.map(([name, label]) => (
            <label key={name} className="check">
              <input type="checkbox" checked={show[name]} onChange={(e) => change({ [name]: e.target.checked })} />
              {label}
            </label>
          ))}
        </fieldset>
        <label className="field">Clock
          <select value={show.hours24 ? "24" : "12"} onChange={(e) => change({ hours24: e.target.value === "24" })}>
            <option value="24">24 hours (18:30)</option>
            <option value="12">12 hours (6:30)</option>
          </select>
        </label>
        <ZoneField value={show.timezone} onChange={(timezone) => change({ timezone })} />
        {show.timezone !== HERE && (
          <p className="hint">This browser is in {HERE}. <button type="button" className="quiet" onClick={() => change({ timezone: HERE })}>Use that</button></p>
        )}
        <div className="save">
          <button className="primary" disabled={busy || !changed}>{busy ? "Saving" : "Save"}</button>
          {changed && !busy && <button type="button" onClick={() => {
            setProblem("");
            setShow(saved);
          }}>Undo changes</button>}
          <span role="status">{changed ? "Not saved yet" : done ? "Saved. The glasses take it over at the next press." : ""}</span>
        </div>
        {problem && <p role="alert" className="problem">{problem}</p>}
      </form>
      <div className="stage">
        <Preview lines={lines} />
      </div>
    </div>
  );
}
