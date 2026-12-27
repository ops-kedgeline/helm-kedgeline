import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { WATCH_DEFAULT, type Watch, type WatchSettings, barParts, offsetMinutes } from "../../shared/contract.ts";
import { type Api, type ServerStatus, reason } from "./api.ts";
import { ago, fullTime } from "./format.ts";
import { Preview } from "./preview.tsx";
import { HERE, ZoneField } from "./zone-field.tsx";

const ROWS: [keyof WatchSettings & ("time" | "battery" | "waiting"), string][] = [
  ["time", "Time"],
  ["battery", "Battery"],
  ["waiting", "Questions and cards waiting"],
];

const NOTHING: Watch = { show: { ...WATCH_DEFAULT, battery: false, waiting: false, timezone: HERE }, utc: 0, offset_min: 0, questions: 0, cards: 0, battery: null, talk: true };

/** The glasses as they would light up right now, and how they are doing. */
function Stage({ watch, show, now, status }: { watch: Watch; show: WatchSettings; now: number; status: ServerStatus | null }) {
  const bar = barParts({ ...watch, show, utc: Math.floor(now / 1000), offset_min: offsetMinutes(show.timezone, new Date(now)), battery: watch.battery ?? 100 });
  return (
    <div className="stage">
      <Preview lines={[]} bar={bar} />
      {status && <Status device={status.device} now={now} />}
    </div>
  );
}

function Status({ device: { battery, last_seen_at: seen }, now }: { device: ServerStatus["device"]; now: number }) {
  return (
    <ul className="facts" aria-label="Status">
      <li className={battery !== null && battery <= 20 ? "problem" : undefined}>
        Battery {battery === null ? "unknown" : battery <= 20 ? `${battery}%, low` : `${battery}%`}
      </li>
      <li title={seen ? fullTime(seen) : undefined}>{seen ? `Seen ${ago(seen, now)}` : "Not seen yet"}</li>
    </ul>
  );
}

/** Without the server there is still the time. */
export function GlassesOff({ now, children }: { now: number; children: ReactNode }) {
  return (
    <div className="studio glasses">
      <Stage watch={NOTHING} show={NOTHING.show} now={now} status={null} />
      <p className="empty">{children}</p>
    </div>
  );
}

/** What a press on the dark glasses shows, with a picture of it right now. */
export function Glasses({ api, now, status }: { api: Api; now: number; status: ServerStatus | null }) {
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
        The settings could not be loaded. {problem}{" "}
        <button className="quiet" onClick={() => {
          setProblem("");
          setRound(round + 1);
        }}>Try again</button>
      </p>
    ) : (
      <p className="empty">Loading the settings.</p>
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

  return (
    <div className="studio glasses">
      <Stage watch={current} show={show} now={now} status={status} />
      <form onSubmit={submit} noValidate>
        <p className="hint">Press the button and this lights up for 4 seconds. Press again for each question or card that waits.</p>
        <fieldset className="options">
          <legend>Show</legend>
          {ROWS.map(([name, label]) => (
            <label key={name} className="check">
              <input type="checkbox" checked={show[name]} onChange={(e) => change({ [name]: e.target.checked })} />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset className="options">
          <legend>By itself</legend>
          <label className="check">
            <input type="checkbox" checked={show.chime} onChange={(e) => change({ chime: e.target.checked })} />
            The time, for 10 seconds at every full and half hour
          </label>
          <p className="hint">That takes about 1% of the battery a day. The glasses stay dark otherwise.</p>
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
    </div>
  );
}
