import { type FormEvent, Suspense, lazy, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Countdown, useActivity } from "./activity.tsx";
import { Api, ApiError } from "./api.ts";
import { type Connection, clearConnection, loadConnection, saveConnection, serverUrl, signIn } from "./connection.ts";
import { Glasses, GlassesOff } from "./glasses.tsx";
import { Log } from "./log.tsx";
import { askPower, PowerButton, usePower } from "./power.tsx";
import { type ServerState, useNow, useServerState } from "./server-state.ts";

// Only the glasses and the log come with the page. The rest loads when it is opened.
const Simulator = lazy(() => import("./simulator.tsx").then((file) => ({ default: file.Simulator })));
const PracticeGlasses = lazy(() => import("./simulator.tsx").then((file) => ({ default: file.PracticeGlasses })));
const Config = lazy(() => import("./config.tsx").then((file) => ({ default: file.Config })));
const Billing = lazy(() => import("./billing.tsx").then((file) => ({ default: file.Billing })));

const SCREENS = { glasses: "Glasses", simulator: "Simulator", config: "Config", billing: "Billing", log: "Captain's log" } as const;
type Screen = keyof typeof SCREENS;
const MOTTOS: Record<Screen, string> = {
  glasses: "What the captain sees, and no more.",
  simulator: "Rehearse in harbour what may happen at sea.",
  config: "Who may hail the captain.",
  billing: "What the voyage costs.",
  log: "What happened aboard, and when.",
};

const namedScreen = () => location.hash.replace(/^#\/?/, "");

const PHONE = "(max-width: 800px), (max-height: 500px)"; // also a phone on its side

function usePhone(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = matchMedia(PHONE);
      query.addEventListener("change", changed);
      return () => query.removeEventListener("change", changed);
    },
    () => matchMedia(PHONE).matches,
  );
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
  const phone = usePhone();
  const [name, setName] = useState(namedScreen);
  // A phone starts with what the glasses show, and nothing else.
  const screen: Screen | "home" = name in SCREENS ? (name as Screen) : phone ? "home" : "glasses";
  const home = screen === "home";
  const [menu, setMenu] = useState(false); // on a phone, the cover is the menu
  const power = usePower(connection);
  const off = power.state !== null && power.state !== "on";
  const server = useServerState(api, screen !== "billing" && !home && !off);
  const now = useNow();
  // Kept here so that a look at another screen does not take them off.
  const [worn, setWorn] = useState(false);

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    function onHash() {
      setName(namedScreen());
      setMenu(false);
      heading.current?.focus();
      scrollTo(0, 0);
    }
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    document.title = home ? "Helm" : `${SCREENS[screen]} - Helm`;
  }, [screen, home]);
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
  const offline = `The server is ${power.state}. Until it is on, agents and webhooks can't reach it, and nothing is saved for later.`;

  return (
    <div className={`book${phone ? " phone" : ""}${menu ? " open" : ""}`} onKeyDown={(e) => e.key === "Escape" && setMenu(false)}>
      {phone && (
        <div className="wheel-bar">
          <button aria-label="Menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><span className="wheel" aria-hidden="true" /></button>
        </div>
      )}
      <header className="cover" inert={phone && !menu}>
        <a className="masthead" href={phone ? "#/" : "#/glasses"} aria-label={phone ? "Helm, home" : "Helm, glasses"} onClick={() => setMenu(false)}>
          <span className="wheel" aria-hidden="true" />
          <Title />
        </a>
        <nav aria-label="Screens" onClick={() => setMenu(false)}>
          {phone && <a href="#/" aria-current={home ? "page" : undefined}>Home</a>}
          {(Object.keys(SCREENS) as Screen[]).map((name) => (
            <a key={name} href={`#/${name}`} aria-current={name === screen ? "page" : undefined}>
              {name === "log" ? "Log" : SCREENS[name]}
            </a>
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
      <main className={home ? "home" : "page"} inert={phone && menu}>
        <h1 ref={heading} tabIndex={-1} className={home ? "hidden" : undefined}>{home ? "Helm" : SCREENS[screen]}</h1>
        {!home && <p className="motto">{MOTTOS[screen]}</p>}
        <Suspense fallback={<p className="empty">Loading.</p>}>
          {off && (home || screen === "glasses") ? <GlassesOff now={now}>{offline}</GlassesOff> : off && screen !== "billing" && (
            <>
              <div className="rowing-boat" aria-hidden="true" />
              <p className="empty">{offline}</p>
            </>
          )}
          {off && home && <PowerButton power={power}>{null}</PowerButton>}
          {!off && home && <PracticeGlasses bare api={api} features={server.status?.features} worn onDone={server.refresh} />}
          {/* At home the glasses say themselves when the server is lost */}
          {!off && screen !== "billing" && server.error && (!home || server.error.status === 401) && <ConnectionProblem server={server} />}
          {!off && screen === "glasses" && <Glasses api={api} now={now} status={server.status} />}
          {!off && screen === "simulator" && <Simulator api={api} server={server} worn={worn} setWorn={setWorn} />}
          {!off && screen === "config" && <Config api={api} server={server} />}
          {screen === "billing" && <Billing connection={connection} api={off ? null : api} />}
          {!off && screen === "log" && <Log api={api} server={server} now={now} />}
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
