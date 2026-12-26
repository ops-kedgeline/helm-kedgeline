import { type FormEvent, Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Countdown, useActivity } from "./activity.tsx";
import { Api, ApiError } from "./api.ts";
import { type Connection, clearConnection, loadConnection, saveConnection, serverUrl, signIn } from "./connection.ts";
import { FEATURES } from "../../shared/contract.ts";
import { FeatureList, useFeatures } from "./features.tsx";
import type { GateDraft } from "./gate.tsx";
import { Glasses, GlassesOff } from "./glasses.tsx";
import type { NewHookUrl } from "./hooks.tsx";
import { Log } from "./log.tsx";
import { askPower, PowerButton, usePower } from "./power.tsx";
import { type ServerState, useNow, useServerState } from "./server-state.ts";
import type { Draft } from "./studio.tsx";

// Only the glasses and the log come with the page. The rest loads when it is opened.
const Drills = lazy(() => import("./drills.tsx").then((file) => ({ default: file.Drills })));
const Studio = lazy(() => import("./studio.tsx").then((file) => ({ default: file.Studio })));
const Gate = lazy(() => import("./gate.tsx").then((file) => ({ default: file.Gate })));
const Hooks = lazy(() => import("./hooks.tsx").then((file) => ({ default: file.Hooks })));
const Billing = lazy(() => import("./billing.tsx").then((file) => ({ default: file.Billing })));

const SCREENS = { glasses: "Glasses", log: "Captain's log", features: "Features", drills: "Drills", studio: "Card studio", gate: "Gate", webhooks: "Webhooks", billing: "Billing" } as const;
type Screen = keyof typeof SCREENS;
const ON_DECK: Screen[] = ["glasses", "log", "features"];
const EXTRA = ["drills", "studio", "gate", "webhooks", "billing"] as const; // in the menu while they are switched on
const MOTTOS: Record<Screen, string> = {
  glasses: "What the captain sees, and no more.",
  log: "What happened aboard, and when.",
  features: "What to take aboard, and what to leave ashore.",
  drills: "Rehearse in harbour what may happen at sea.",
  studio: "Write a signal, and see it as the wearer will.",
  gate: "Who may hail the captain, and when.",
  webhooks: "Harbours that may send word.",
  billing: "What the voyage costs.",
};

function currentScreen(): Screen {
  const name = location.hash.replace(/^#\/?/, "");
  return name in SCREENS ? (name as Screen) : "glasses";
}

export function App() {
  const [connection, setConnection] = useState(loadConnection);
  const [byToken, setByToken] = useState(!import.meta.env.VITE_API_URL); // without a server of its own, the page asks for one
  useEffect(() => {
    if (!connection) document.title = "Sign in - Helm";
  }, [connection]);
  if (!connection) {
    const Form = byToken ? Connect : SignIn;
    return (
      <div className="book sign-in">
        <header className="cover">
          <span className="wheel" aria-hidden="true" />
          <Title />
          <div className="packet-ship" aria-hidden="true" />
        </header>
        <main className="page">
          <Form
            onConnect={(made) => {
              saveConnection(made);
              setConnection(made);
            }}
          />
          {import.meta.env.VITE_API_URL && (
            <button className="quiet" onClick={() => setByToken(!byToken)}>{byToken ? "Use email and password" : "Use a token instead"}</button>
          )}
        </main>
      </div>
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

/** The label on the cover, lettered like the title of the Kedge Line chart. */
function Title() {
  return (
    <div className="title">
      <p className="name">Helm</p>
      <p className="under">The Captain's Log</p>
    </div>
  );
}

function SignIn({ onConnect }: { onConnect: (connection: Connection) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setProblem("");
    setBusy(true);
    try {
      onConnect(await signIn(email, password));
    } catch (caught) {
      setProblem((caught as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Sign in</h1>
      <p className="motto">Come aboard, captain. The log is waiting.</p>
      <form onSubmit={submit} noValidate>
        <label className="field">
          Email
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" spellCheck={false} />
        </label>
        <label className="field">
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        {problem && <p role="alert" className="problem">{problem}</p>}
        <button className="primary" disabled={busy}>{busy ? "Signing in" : "Sign in"}</button>
      </form>
    </>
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
    let connection: Connection | undefined;
    try {
      connection = { url: serverUrl(url), token: token.trim() };
      if (!connection.token) throw new Error("Enter the API token.");
      await new Api(connection).status();
      onConnect(connection);
    } catch (caught) {
      if (connection && caught instanceof ApiError && caught.status === 0) {
        // Switched off is no reason to stay out: the switch is inside, and it has checked the token.
        const power = await askPower(connection).catch(() => null);
        if (power && power !== "on") return onConnect(connection);
      }
      setProblem(
        caught instanceof ApiError && caught.status === 0
          ? `No usable answer from the server. Check the address, and that the server's WEB_ORIGINS includes ${location.origin}.`
          : (caught as Error).message,
      );
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Connect to your server</h1>
      <p className="motto">Come aboard, captain. The log is waiting.</p>
      <form onSubmit={submit} noValidate>
        <label className="field">
          Server address
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://your-app.fly.dev" autoComplete="off" spellCheck={false} />
        </label>
        <label className="field">
          API token
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" aria-describedby="token-hint" />
        </label>
        <p id="token-hint" className="hint">
          The server's API_TOKEN. It is kept in this browser until you sign out.
        </p>
        {problem && <p role="alert" className="problem">{problem}</p>}
        <button className="primary" disabled={busy}>{busy ? "Connecting" : "Connect"}</button>
      </form>
    </>
  );
}

function Shell({ connection, onDisconnect }: { connection: Connection; onDisconnect: () => void }) {
  const api = useMemo(() => new Api(connection), [connection]);
  const [wanted, setScreen] = useState(currentScreen);
  const power = usePower(connection);
  const off = power.state !== null && power.state !== "on";
  const server = useServerState(api, (wanted === "glasses" || wanted === "log" || wanted === "drills") && !off);
  const [features, setFeatures] = useFeatures(server.status);
  // The address of something that is switched off leads to its switch.
  const screen = wanted in FEATURES && !features[wanted as keyof typeof FEATURES] ? "features" : wanted;
  const extra = EXTRA.filter((name) => features[name]);
  const now = useNow();
  // Kept here so that a look at another screen does not lose unfinished work.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [gateDraft, setGateDraft] = useState<GateDraft | null>(null);
  const [worn, setWorn] = useState(false);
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
  const { refresh } = server;
  const wasOff = useRef(false);
  useEffect(() => {
    if (wasOff.current && !off) void refresh();
    wasOff.current = off;
  }, [off, refresh]);
  // No answer may mean that it turned itself off. Once it answers again, the switch may too.
  const { recheck } = power;
  const wasLost = useRef(false);
  useEffect(() => {
    const lost = server.error?.status === 0;
    if (lost || wasLost.current) recheck();
    wasLost.current = lost;
  }, [server.error, recheck]);
  const left = useActivity(api, server, off, recheck);
  const offline = `The server is ${power.state}. Until it is on, agents and webhooks can't reach it, and nothing is saved for later. It turns itself off when you have not used this page for a while.`;

  return (
    <div className="book">
      <header className="cover">
        <a className="masthead" href="#/glasses" aria-label="Helm, glasses">
          <span className="wheel" aria-hidden="true" />
          <Title />
        </a>
        <nav aria-label="Screens">
          {([["On deck", ON_DECK], ["Aboard", extra]] as [string, Screen[]][]).map(([deck, names]) => names.length > 0 && (
            <div key={deck} role="group" aria-label={deck}>
              <span aria-hidden="true">{deck}</span>
              {names.map((name) => (
                <a key={name} href={`#/${name}`} aria-current={name === screen ? "page" : undefined}>
                  {name === "log" ? "Log" : name === "studio" ? "Studio" : SCREENS[name]}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="status">
          <PowerButton power={power}>{!off && <Countdown left={left} onEnd={refresh} />}</PowerButton>
        </div>
        <footer>
          <span>Connected to {new URL(connection.url).host}</span>
          <button className="quiet" onClick={onDisconnect}>Sign out</button>
        </footer>
      </header>
      <main className="page">
        <h1 ref={heading} tabIndex={-1}>{SCREENS[screen]}</h1>
        <p className="motto">{MOTTOS[screen]}</p>
        <Suspense fallback={<p className="empty">Loading.</p>}>
          {off && screen === "glasses" ? <GlassesOff now={now}>{offline}</GlassesOff> : off && screen !== "studio" && screen !== "billing" && (
            <>
              <div className="rowing-boat" aria-hidden="true" />
              <p className="empty">{offline}</p>
            </>
          )}
          {!off && screen !== "billing" && server.error && <ConnectionProblem server={server} />}
          {!off && screen === "glasses" && <Glasses api={api} now={now} status={server.status} />}
          {!off && screen === "log" && <Log api={api} server={server} now={now} />}
          {!off && screen === "features" && <FeatureList api={api} features={features} setFeatures={setFeatures} onDone={refresh} />}
          {!off && screen === "drills" && <Drills api={api} server={server} worn={worn} setWorn={setWorn} />}
          {screen === "studio" && <Studio api={api} draft={draft} setDraft={setDraft} onSent={server.refresh} />}
          {!off && screen === "gate" && <Gate api={api} draft={gateDraft} setDraft={setGateDraft} />}
          {!off && screen === "webhooks" && <Hooks api={api} now={now} created={newHook} setCreated={setNewHook} />}
          {screen === "billing" && <Billing connection={connection} />}
        </Suspense>
      </main>
    </div>
  );
}

function ConnectionProblem({ server }: { server: ServerState }) {
  if (server.error?.status === 401) {
    return <p role="alert" className="problem banner">The server refused the token. Sign out, then sign in again.</p>;
  }
  return (
    <p role="alert" className="problem banner">
      {server.error?.message}{" "}
      {server.checkedAt && `Showing what was here at ${new Date(server.checkedAt).toLocaleTimeString()}. `}
      <button className="quiet" onClick={() => void server.refresh()}>Try again</button>
    </p>
  );
}
