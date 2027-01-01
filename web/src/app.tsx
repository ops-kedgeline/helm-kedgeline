import { type FormEvent, Suspense, lazy, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Api, ApiError } from "./api.ts";
import { type Connection, clearConnection, loadConnection, saveConnection, serverUrl, signIn } from "./connection.ts";
import { Glasses } from "./glasses.tsx";
import { askPower, PowerButton, usePower } from "./power.tsx";
import { Preview } from "./preview.tsx";
import { type ServerState, useNow, useServerState } from "./server-state.ts";

// The glasses' display comes with the page. What opens next to it loads when it is opened.
const Log = lazy(() => import("./log.tsx").then((file) => ({ default: file.Log })));
const Billing = lazy(() => import("./billing.tsx").then((file) => ({ default: file.Billing })));
const Options = lazy(() => import("./options.tsx").then((file) => ({ default: file.Options })));

/** What is open, as in the address: only the glasses, on a phone the menu, or a page next to the glasses. */
type Place = "glasses" | "menu" | keyof typeof PAGES;
const PAGES = { options: "Options", log: "Log", billing: "Billing" } as const;

function namedPlace(): Place {
  const name = location.hash.replace(/^#\/?/, "");
  return name === "menu" || name in PAGES ? (name as Place) : "glasses";
}

function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = matchMedia(query);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    () => matchMedia(query).matches,
  );
}

/** A phone on its side with the camera to the right. The buttons go to the other side then. */
function useTurnedRight(): boolean {
  return useSyncExternalStore(
    (changed) => {
      screen.orientation?.addEventListener("change", changed);
      return () => screen.orientation?.removeEventListener("change", changed);
    },
    () => screen.orientation?.angle === 270,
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
  const phone = useMedia("(max-width: 800px), (max-height: 500px)"); // also one on its side
  const sideways = useMedia("(max-height: 500px) and (orientation: landscape)");
  const turnedRight = useTurnedRight();
  const [named, setNamed] = useState(namedPlace);
  const place = named === "menu" && !phone ? "glasses" : named; // a computer always has the menu on the left
  const menu = place === "menu";
  const page = place === "glasses" || place === "menu" ? null : place;
  const power = usePower(connection);
  const off = power.state !== null && power.state !== "on";
  const server = useServerState(api, page === "log" && !off);
  const now = useNow();

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    function onHash() {
      setNamed(namedPlace());
      scrollTo(0, 0);
    }
    addEventListener("hashchange", onHash);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    document.title = page ? `${PAGES[page]} - Helm` : "Helm";
    if (page) heading.current?.focus();
  }, [page]);

  const { refresh } = server;
  const wasOff = useRef(false);
  useEffect(() => {
    if (wasOff.current && !off) void refresh();
    wasOff.current = off;
  }, [off, refresh]);
  // No answer may mean that the server is off, or starting again.
  const { recheck } = power;
  const lost = server.error?.status === 0;
  useEffect(() => {
    if (lost) recheck();
  }, [lost, recheck]);

  /** On a phone the wheel goes one step back: from a page to the menu, and from the menu to the glasses. Replaced in
   *  the history, so that swiping back does not go in circles. */
  function turnWheel() {
    if (place === "glasses") return void (location.hash = "#/menu");
    history.replaceState(null, "", menu ? "#/" : "#/menu");
    setNamed(namedPlace());
    scrollTo(0, 0);
  }

  const shape = [phone && "phone", sideways && "sideways", sideways && turnedRight && "turned-right", page && "with-page", menu && "at-menu"].filter(Boolean).join(" ");
  return (
    <div className={`book ${shape}`} onKeyDown={(e) => menu && e.key === "Escape" && turnWheel()}>
      {phone && (
        <div className="wheel-bar">
          <button aria-label={menu ? "Back to the glasses" : page ? "Back to the menu" : "Menu"} onClick={turnWheel}><span className="wheel" aria-hidden="true" /></button>
        </div>
      )}
      <header className="cover" inert={phone && !menu}>
        <div className="masthead">
          <span className="wheel" aria-hidden="true" />
          <Title />
        </div>
        <nav aria-label="Pages">
          {!phone && <a href="#/" aria-current={page ? undefined : "page"}>Glasses</a>}
          {(Object.keys(PAGES) as (keyof typeof PAGES)[]).map((name) => (
            <a key={name} href={`#/${name}`} aria-current={name === page ? "page" : undefined}>{PAGES[name]}</a>
          ))}
        </nav>
        <footer>
          {!off && <PowerButton power={power} />}
          <button className="quiet" onClick={onDisconnect}>Sign out</button>
        </footer>
      </header>
      <main inert={menu}>
        <div className="deck">
          {off ? (
            <section className="glasses" aria-label="Glasses">
              <Preview />
              <p className="hint">The server is {power.state}. Until it is on, nothing reaches the glasses.</p>
              <PowerButton power={power} />
            </section>
          ) : <Glasses api={api} features={server.status?.features} sideways={sideways} onDone={refresh} onLost={recheck} />}
          {/* When the server does not answer, the glasses say so themselves */}
          {!off && server.error && (page === "log" || server.error.status !== 0) && <ConnectionProblem server={server} />}
        </div>
        {page && (
          <article className="page">
            <h1 ref={heading} tabIndex={-1}>{PAGES[page]}</h1>
            <Suspense fallback={<p className="empty">Loading.</p>}>
              {page === "billing" ? <Billing connection={connection} api={off ? null : api} />
                : off ? <p className="empty">This is on the server, which is {power.state}.</p>
                : page === "options" ? <Options api={api} server={server} />
                : <Log server={server} now={now} />}
            </Suspense>
          </article>
        )}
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
