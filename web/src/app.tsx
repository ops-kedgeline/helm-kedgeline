import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Api, ApiError } from "./api.ts";
import { type Connection, clearConnection, loadConnection, saveConnection, serverUrl } from "./connection.ts";
import { ago, fullTime } from "./format.ts";
import { Gate, type GateDraft } from "./gate.tsx";
import { Hooks, type NewHookUrl } from "./hooks.tsx";
import { Inbox } from "./inbox.tsx";
import { type ServerState, useNow, useServerState } from "./server-state.ts";
import { type Draft, EMPTY_DRAFT, Studio } from "./studio.tsx";

const SCREENS = { inbox: "Inbox", studio: "Card studio", gate: "Gate", webhooks: "Webhooks" } as const;
type Screen = keyof typeof SCREENS;

function currentScreen(): Screen {
  const name = location.hash.replace(/^#\/?/, "");
  return name in SCREENS ? (name as Screen) : "inbox";
}

export function App() {
  const [connection, setConnection] = useState(loadConnection);
  if (!connection) {
    return (
      <Connect
        onConnect={(made) => {
          saveConnection(made);
          setConnection(made);
        }}
      />
    );
  }
  return (
    <Shell
      connection={connection}
      onDisconnect={() => {
        clearConnection();
        setConnection(null);
      }}
    />
  );
}

function Connect({ onConnect }: { onConnect: (connection: Connection) => void }) {
  const [url, setUrl] = useState(import.meta.env.VITE_API_URL ?? "");
  const [token, setToken] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblem("");
    setBusy(true);
    try {
      const connection = { url: serverUrl(url), token: token.trim() };
      if (!connection.token) throw new Error("Enter the API token.");
      await new Api(connection).status();
      onConnect(connection);
    } catch (caught) {
      setProblem(
        caught instanceof ApiError && caught.status === 0
          ? `No usable answer from the server. Check the address, and that the server's WEB_ORIGINS includes ${location.origin}.`
          : (caught as Error).message,
      );
      setBusy(false);
    }
  }

  return (
    <main className="connect">
      <p className="wordmark">Helm</p>
      <h1>Connect to your server</h1>
      <form onSubmit={submit} noValidate>
        <label className="field">
          Server address
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-app.up.railway.app" autoComplete="off" spellCheck={false} />
        </label>
        <label className="field">
          API token
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" aria-describedby="token-hint" />
        </label>
        <p id="token-hint" className="hint">
          The server's API_TOKEN. It is kept in this browser until you disconnect.
        </p>
        {problem && <p role="alert" className="problem">{problem}</p>}
        <button className="primary" disabled={busy}>{busy ? "Connecting" : "Connect"}</button>
      </form>
    </main>
  );
}

function Shell({ connection, onDisconnect }: { connection: Connection; onDisconnect: () => void }) {
  const api = useMemo(() => new Api(connection), [connection]);
  const [screen, setScreen] = useState(currentScreen);
  const server = useServerState(api, screen === "inbox");
  const now = useNow();
  // Kept here so that a look at another screen does not lose unfinished work.
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [gateDraft, setGateDraft] = useState<GateDraft | null>(null);
  const [newHook, setNewHook] = useState<NewHookUrl | null>(null);

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    function onHash() {
      setScreen(currentScreen());
      heading.current?.focus();
      scrollTo(0, 0);
    }
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    document.title = `${SCREENS[screen]} - Helm`;
  }, [screen]);

  return (
    <>
      <header>
        <nav aria-label="Screens">
          {(Object.keys(SCREENS) as Screen[]).map((name) => (
            <a key={name} href={`#/${name}`} aria-current={name === screen ? "page" : undefined}>
              {name === "studio" ? "Studio" : SCREENS[name]}
            </a>
          ))}
        </nav>
        <StatusStrip server={server} now={now} />
      </header>
      <main>
        <h1 ref={heading} tabIndex={-1}>{SCREENS[screen]}</h1>
        {server.error && <ConnectionProblem server={server} />}
        {screen === "inbox" && <Inbox server={server} now={now} />}
        {screen === "studio" && <Studio api={api} draft={draft} setDraft={setDraft} onSent={server.refresh} />}
        {screen === "gate" && <Gate api={api} draft={gateDraft} setDraft={setGateDraft} />}
        {screen === "webhooks" && <Hooks api={api} now={now} created={newHook} setCreated={setNewHook} />}
      </main>
      <footer>
        <span>Connected to {new URL(connection.url).host}</span>
        <button className="quiet" onClick={onDisconnect}>Disconnect</button>
      </footer>
    </>
  );
}

function ConnectionProblem({ server }: { server: ServerState }) {
  if (server.error?.status === 401) {
    return <p role="alert" className="problem banner">The server refused the token. Disconnect below, then connect with the current one.</p>;
  }
  return (
    <p role="alert" className="problem banner">
      {server.error?.message}{" "}
      {server.checkedAt && `Showing what was here at ${new Date(server.checkedAt).toLocaleTimeString()}. `}
      <button className="quiet" onClick={() => void server.refresh()}>Try again</button>
    </p>
  );
}

function StatusStrip({ server, now }: { server: ServerState; now: number }) {
  const status = server.status;
  if (!status) return <p className="strip">{server.error ? "Status unknown" : "Loading status"}</p>;
  const { battery, last_seen_at: seen } = status.device;
  return (
    <ul className="strip" aria-label="Status">
      <li className={battery !== null && battery <= 20 ? "problem" : undefined}>
        Glasses {battery === null ? "battery unknown" : battery <= 20 ? `${battery}%, low` : `${battery}%`}
      </li>
      <li title={seen ? fullTime(seen) : undefined}>{seen ? `Seen ${ago(seen, now)}` : "Not seen yet"}</li>
      <li>{status.counts.held} held</li>
      <li>{status.now_last_hour} shown in the last hour</li>
    </ul>
  );
}
