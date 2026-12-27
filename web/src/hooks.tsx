import { type FormEvent, useEffect, useState } from "react";
import { type Api, type Hook, reason } from "./api.ts";
import { ago } from "./format.ts";

export interface NewHookUrl {
  name: string;
  url: string;
}

interface Props {
  api: Api;
  now: number;
  created: NewHookUrl | null;
  setCreated: (created: NewHookUrl | null) => void;
}

export function Hooks({ api, now, created, setCreated }: Props) {
  const [hooks, setHooks] = useState<Hook[] | null>(null);
  const [loadProblem, setLoadProblem] = useState("");
  const [round, setRound] = useState(0);
  const [name, setName] = useState("");
  const [template, setTemplate] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    api.hooks().then(
      (list) => {
        if (!current) return;
        setHooks(list);
        setLoadProblem("");
      },
      (caught) => current && setLoadProblem(reason(caught)),
    );
    return () => {
      current = false;
    };
  }, [api, round]);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem("");
    try {
      const { path } = await api.createHook({ name: name.trim(), ...(template.trim() ? { template: template.trim() } : {}) });
      setCreated({ name: name.trim(), url: api.url + path });
      setName("");
      setTemplate("");
      setRound((n) => n + 1);
    } catch (caught) {
      setProblem(`Not created. ${reason(caught)}`);
    }
    setBusy(false);
  }

  return (
    <>
      {created && <NewUrl key={created.url} created={created} onDone={() => setCreated(null)} />}

      <section aria-labelledby="new-hook">
        <h2 id="new-hook">New webhook</h2>
        <p className="hint">Gives a service, such as GitHub, a URL to post to. What it sends becomes a card, never a question.</p>
        <form onSubmit={create}>
          <div className="fields">
            <label className="field">Name<input value={name} onChange={(e) => setName(e.target.value)} aria-describedby="name-hint" /></label>
            <label className="field wide">Card text (optional)
              <input value={template} onChange={(e) => setTemplate(e.target.value)} placeholder="{{repository.name}}: {{action}}" spellCheck={false} aria-describedby="template-hint" />
            </label>
          </div>
          <p id="name-hint" className="hint">The name is the card's source, so your rules can match it.</p>
          <p id="template-hint" className="hint">Names in {"{{ }}"} are filled in from the JSON that arrives. Left empty, the card shows its text, message, title, subject or summary.</p>
          <button className="primary" disabled={busy || !name.trim()}>{busy ? "Creating" : "Create"}</button>
          {problem && <p role="alert" className="problem">{problem}</p>}
        </form>
      </section>

      <section aria-labelledby="hooks">
        <h2 id="hooks">Your webhooks</h2>
        {loadProblem && (
          <p role="alert" className="problem">
            The webhooks could not be loaded. {loadProblem} <button className="quiet" onClick={() => setRound(round + 1)}>Try again</button>
          </p>
        )}
        {hooks === null ? (
          !loadProblem && <p className="empty">Loading webhooks.</p>
        ) : hooks.length === 0 ? (
          <p className="empty">No webhooks yet.</p>
        ) : (
          <ul className="list">
            {hooks.map((hook) => (
              <li key={hook.id}>
                <HookRow hook={hook} now={now} api={api} onDeleted={() => {
                  setHooks((old) => old && old.filter((other) => other.id !== hook.id));
                }} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function NewUrl({ created, onDone }: { created: NewHookUrl; onDone: () => void }) {
  const [copied, setCopied] = useState<"" | "Copied" | "Could not copy. Select the URL and copy it yourself.">("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(created.url);
      setCopied("Copied");
    } catch {
      setCopied("Could not copy. Select the URL and copy it yourself.");
    }
  }
  return (
    <section className="new-url" aria-labelledby="new-url">
      <h2 id="new-url">URL for {created.name}</h2>
      <p>Copy it now. It is shown only this once, and anyone who has it can send you cards.</p>
      <div className="copy">
        <input readOnly value={created.url} aria-label="Webhook URL" onFocus={(e) => e.target.select()} />
        <button autoFocus className="primary" onClick={() => void copy()}>Copy</button>
        <button onClick={onDone}>Done</button>
      </div>
      <p role="status" className="hint">{copied}</p>
    </section>
  );
}

function HookRow({ hook, now, api, onDeleted }: { hook: Hook; now: number; api: Api; onDeleted: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  async function remove() {
    setBusy(true);
    try {
      await api.deleteHook(hook.id);
      onDeleted();
    } catch (caught) {
      setProblem(`Not deleted. ${reason(caught)}`);
      setBusy(false);
      setAsking(false);
    }
  }
  return (
    <div className="row">
      <p className="row-text" dir="auto">{hook.name}</p>
      <p className="row-status">
        {!asking && <button className="quiet" onClick={() => setAsking(true)} aria-label={`Delete ${hook.name}`}>Delete</button>}
      </p>
      <p className="facts">
        <span>{hook.last_used_at ? `last used ${ago(hook.last_used_at, now)}` : "never used"}</span>
        <span>made {ago(hook.created_at, now)}</span>
        {hook.template && <code>{hook.template}</code>}
      </p>
      {asking && (
        <div className="actions" role="group" aria-label={`Delete ${hook.name}?`}>
          <span>Delete it? Whatever uses its URL will stop working.</span>
          <button autoFocus onClick={() => setAsking(false)}>Cancel</button>
          <button className="danger" disabled={busy} onClick={() => void remove()}>{busy ? "Deleting" : "Yes, delete"}</button>
        </div>
      )}
      {problem && <p role="alert" className="problem">{problem}</p>}
    </div>
  );
}
