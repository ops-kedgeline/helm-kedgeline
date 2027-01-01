import { act, cleanup, configure, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockServer } from "../mock/api.ts";
import { App } from "../src/app.tsx";
import { serverUrl } from "../src/connection.ts";
import { POLL_MS } from "../src/server-state.ts";

configure({ asyncUtilTimeout: 5_000 }); // one second is too short on GitHub's machines

const URL_ = "https://helm.example";
let mock: MockServer;
let user: ReturnType<typeof userEvent.setup>;

function open(page = "log") {
  location.hash = `#/${page}`;
  localStorage.setItem("helm.connection", JSON.stringify({ url: URL_, token: "secret-token" }));
  return render(<App />);
}

const question = (name: string) => screen.findByRole("article", { name });
const count = (route: string) => mock.requests.filter((r) => r === route).length;

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  mock = new MockServer("secret-token");
  vi.stubGlobal("fetch", mock.fetch);
  user = userEvent.setup();
  localStorage.clear();
  location.hash = "";
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  setHidden(false);
});

describe("connection", () => {
  it("checks the server and token, remembers them, and forgets them on disconnect", async () => {
    const fetch = vi.fn(mock.fetch);
    vi.stubGlobal("fetch", fetch);
    render(<App />);
    await user.type(screen.getByLabelText("Server address"), "helm.example/");
    await user.type(screen.getByLabelText("API token"), "wrong");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect((await screen.findByRole("alert")).textContent).toContain("The server refused the token.");
    expect(localStorage.length).toBe(0);

    await user.clear(screen.getByLabelText("API token"));
    await user.type(screen.getByLabelText("API token"), "secret-token");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("region", { name: "Glasses" })).toBeTruthy(); // the first thing you see
    expect(localStorage.getItem("helm.connection")).toContain("secret-token");
    for (const [url] of fetch.mock.calls) expect(String(url)).not.toContain("secret-token");

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("heading", { name: "Connect to your server" })).toBeTruthy();
    expect(localStorage.length).toBe(0);
  });

  it("signs in with an email and password on its own site, also while the server is off", async () => {
    vi.stubEnv("VITE_API_URL", URL_);
    const sent: string[] = [];
    let answer: () => Response | Promise<Response> = () => Promise.reject(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const { pathname, origin, href } = new URL(String(input));
      expect(href).not.toContain("sesame");
      if (pathname === "/api/power") return Response.json({ state: "off", server: URL_ });
      if (pathname !== "/api/login") throw new TypeError("Failed to fetch");
      expect(origin).toBe(location.origin);
      sent.push(String(init?.body));
      return answer();
    });
    render(<App />);
    const submit = () => user.click(screen.getByRole("button", { name: "Sign in" }));
    const says = (text: string) => waitFor(() => expect(screen.getByRole("alert").textContent).toBe(text));
    await submit();
    await says("Enter your email and password.");
    expect(sent).toEqual([]);

    await user.type(screen.getByLabelText("Email"), "me@helm.example");
    await user.type(screen.getByLabelText("Password"), "sesame");
    await submit();
    await says("Signing in did not work. Try again.");
    answer = () => Response.json({ error: "Wrong email or password." }, { status: 401 });
    await submit();
    await says("Wrong email or password.");
    answer = () => new Response("blocked", { status: 429 });
    await submit();
    await says("Too many tries. Wait an hour, then try again.");
    expect(localStorage.length).toBe(0);

    answer = () => Response.json({ token: "secret-token", server: URL_ });
    await submit();
    expect(await screen.findByText(/^The server is off\./)).toBeTruthy();
    expect(JSON.parse(sent.at(-1)!)).toEqual({ email: "me@helm.example", password: "sesame" });
    expect(localStorage.getItem("helm.connection")).not.toContain("sesame");
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(document.title).toBe("Sign in - Helm");
    expect(localStorage.length).toBe(0);
  });

  it("still takes a token instead", async () => {
    vi.stubEnv("VITE_API_URL", URL_);
    render(<App />);
    await user.click(screen.getByRole("button", { name: "Use a token instead" }));
    expect((screen.getByLabelText("Server address") as HTMLInputElement).value).toBe(URL_);
    await user.type(screen.getByLabelText("API token"), "secret-token");
    await user.click(screen.getByRole("button", { name: "Use email and password" }));
    expect(screen.getByLabelText("Password")).toBeTruthy();
  });

  it("only sends the token over https, or to this computer", () => {
    expect(serverUrl("helm.example/v1/")).toBe("https://helm.example");
    expect(serverUrl("localhost:8787")).toBe("http://localhost:8787");
    expect(() => serverUrl("http://helm.example")).toThrow("https");
    expect(() => serverUrl("http://localhost.evil.example")).toThrow("https");
    expect(() => serverUrl("javascript:alert(1)")).toThrow();
    expect(() => serverUrl("")).toThrow("Enter the server address.");
  });
});

describe("the server's button", () => {
  let state: string;
  let pressed: number;

  /** Vercel's function in front of the mock server, which only answers while it is on. */
  function withSwitch(start: string, server = URL_) {
    state = start;
    pressed = 0;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (new URL(String(input)).pathname !== "/api/power") {
        if (state !== "on" && server === URL_) throw new TypeError("Failed to fetch");
        return mock.fetch(input, init);
      }
      if (new Headers(init?.headers).get("Authorization") !== "Bearer secret-token") return Response.json({ error: "No." }, { status: 401 });
      if (init?.method === "POST") {
        pressed++;
        state = "starting";
      }
      return Response.json({ state, server });
    });
  }

  it("turns the server on, waits for it, and starts it again", async () => {
    mock.add({ text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
    withSwitch("off");
    open();
    expect(await screen.findByText("This is on the server, which is off.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByRole("button", { name: "Server starting" })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("article", { name: "Ship it?" })).toBeNull();
    state = "on";
    expect(await screen.findByRole("button", { name: "Restart server" }, { timeout: 4_000 })).toBeTruthy();
    expect(await question("Ship it?")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Restart server" }));
    expect(await screen.findByText("This is on the server, which is starting.")).toBeTruthy();
    state = "on";
    expect(await question("Ship it?")).toBeTruthy();
    expect(pressed).toBe(2);
  });

  it("lets you in while the server is off, but not with a wrong token", async () => {
    withSwitch("off");
    render(<App />);
    await user.type(screen.getByLabelText("Server address"), "helm.example");
    await user.type(screen.getByLabelText("API token"), "wrong");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect((await screen.findByRole("alert")).textContent).toContain("No usable answer");
    await user.clear(screen.getByLabelText("API token"));
    await user.type(screen.getByLabelText("API token"), "secret-token");
    await user.click(screen.getByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("button", { name: "Turn on" })).toBeTruthy();
  });

  it("shows dark glasses while the server is off, and can turn it on from there", async () => {
    withSwitch("off");
    open("");
    const main = within(await screen.findByRole("main"));
    expect(await main.findByText("The server is off. Until it is on, nothing reaches the glasses.")).toBeTruthy();
    expect(main.getByRole("img", { name: "Glasses are dark" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await user.click(main.getByRole("button", { name: "Turn on" }));
    state = "on";
    expect(await screen.findByRole("textbox", { name: "Say something" }, { timeout: 15_000 })).toBeTruthy();
  });

  it("notices when the server went off", async () => {
    withSwitch("on");
    open();
    expect(await screen.findByRole("button", { name: "Restart server" })).toBeTruthy();
    expect(await screen.findByText("No open questions.")).toBeTruthy();
    state = "off";
    setHidden(true);
    setHidden(false);
    expect(await screen.findByText("This is on the server, which is off.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("hides the button when it belongs to another server", async () => {
    withSwitch("off", "https://other.example");
    open();
    expect(await screen.findByText("No open questions.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });
});

describe("log", () => {
  it("answers a question at once and keeps it in place", async () => {
    const card = mock.add({ text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
    open();
    const ask = await question("Ship it?");
    await user.click(within(ask).getByRole("button", { name: "Wait" }));
    expect(ask.textContent).toContain("You answered: Wait");
    await waitFor(() => expect(card).toMatchObject({ status: "answered", answer: 1, answered_via: "web" }));
    await waitFor(() => expect(ask.textContent).not.toContain("sending"));
    expect(within(ask).queryByRole("button")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear closed" }));
    expect(screen.getByText("No open questions.")).toBeTruthy();
    expect(await screen.findByText("You answered “Wait” to")).toBeTruthy(); // its new line in the log
  });

  it("asks for a second click when the question wants one", async () => {
    const card = mock.add({ text: "Delete it?", options: ["Delete", "Keep"], confirm: true, status: "held" });
    open();
    const ask = await question("Delete it?");
    await user.click(within(ask).getByRole("button", { name: "Delete" }));
    expect(card.status).toBe("held");
    expect(within(ask).getByRole("button", { name: "Cancel" })).toBe(document.activeElement);
    await user.click(within(ask).getByRole("button", { name: "Yes, send Delete" }));
    await waitFor(() => expect(card).toMatchObject({ status: "answered", answer: 0 }));
  });

  it("explains when the glasses answered first", async () => {
    const card = mock.add({ text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
    open();
    const ask = await question("Ship it?");
    Object.assign(card, { status: "answered", answer: 0, answered_via: "glasses" });
    await user.click(within(ask).getByRole("button", { name: "Wait" }));
    expect((await within(ask).findByRole("alert")).textContent).toContain("You had already answered this on the glasses. That answer stands.");
    expect(ask.textContent).toContain("Answered on the glasses: Ship");
    expect(ask.textContent).not.toContain("You answered: Wait");
  });

  it("puts the question back when the answer did not get through", async () => {
    mock.add({ text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
    open();
    const ask = await question("Ship it?");
    mock.failNext = { match: "/answer", status: 0 };
    await user.click(within(ask).getByRole("button", { name: "Ship" }));
    expect((await within(ask).findByRole("alert")).textContent).toContain("may not have been sent");
    await user.click(within(ask).getByRole("button", { name: "Ship" }));
    await waitFor(() => expect(mock.cards[0].status).toBe("answered"));
    expect(within(ask).queryByRole("alert")).toBeNull();
  });

  it("shows untrusted text as text", async () => {
    mock.add({ text: "<img src=x onerror=alert(1)>", body: "<script>alert(1)</script>" });
    const { container } = open();
    await screen.findByText("<img src=x onerror=alert(1)>");
    expect(container.querySelector("img, script")).toBeNull();
  });

  it("refreshes while visible and stops when hidden", async () => {
    vi.useFakeTimers();
    open();
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await wait(100);
    const first = count("GET /v1/status");
    await wait(POLL_MS + 100);
    expect(count("GET /v1/status")).toBe(first + 1);
    act(() => setHidden(true));
    await wait(POLL_MS * 6);
    expect(count("GET /v1/status")).toBe(first + 1);
    await act(async () => setHidden(false));
    await wait(100);
    expect(count("GET /v1/status")).toBe(first + 2);
  });
});

it("loads older cards on request", async () => {
  for (let i = 0; i < 60; i++) mock.add({ text: `card ${i}` }, i);
  open();
  await screen.findByText("card 0");
  expect(screen.queryByText("card 59")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Load older entries" }));
  expect(await screen.findByText("card 59")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load older entries" })).toBeNull();
});

it("writes the log by day, with what was said, and remarks", async () => {
  mock.add({ text: "Build done", source: "ci", body: "All 318 checks", status: "held", gate_reason: "held: quiet hours" }, 2 * 24 * 60);
  mock.write("shown", { card: mock.cards[0] });
  open();
  await screen.findByText("Shown on the glasses");
  const [today, before] = [...document.querySelectorAll<HTMLElement>(".day")];
  expect(today.textContent).toContain("Shown on the glasses Build done");
  expect(before.textContent).toContain("Held: quiet hours");
  expect(within(before).getByText("All 318 checks")).toBeTruthy();
  expect(within(today).queryByText("All 318 checks")).toBeNull();
  mock.failNext = { match: "/dismiss", status: 500 };
  await user.click(screen.getByRole("button", { name: "Dismiss Build done" }));
  expect((await within(before).findByRole("alert")).textContent).toBe("Not sent. Made to fail.");
});

it("shows each provider's bill, also while the server is off", async () => {
  const nothing = { problem: null, plan: null, period: null, project_cents: null, account_due_cents: null, credit: null, usage: [], link: null };
  vi.stubGlobal("fetch", async (input: string | URL) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/power") return Response.json({ state: "off", server: URL_ });
    if (path !== "/api/billing") throw new TypeError("Failed to fetch");
    return Response.json({ checked_at: "2026-12-23T12:00:00Z", bills: [
      { ...nothing, name: "Fly.io", status: "ok", plan: "Free Plan", project_cents: 0.4, account_due_cents: 0, credit: { left_cents: 450, of_cents: 500 },
        usage: [{ name: "Machine", amount: 2.5, unit: "hours", limit: null, cents: 120 }] },
      { ...nothing, name: "Neon", status: "ok", plan: "free_v3", usage: [{ name: "Storage", amount: 32, unit: "MB", limit: 1000, cents: null }] },
      { ...nothing, name: "Vercel", status: "failed", problem: "It refused the token, which may have expired." },
    ] });
  });
  open("billing");
  const fly = await screen.findByRole("region", { name: "Fly.io" });
  expect(fly.textContent).toContain("under $0.01");
  expect(fly.textContent).toContain("$4.50 of $5.00 credit left");
  expect(fly.textContent).toContain("2.5 hours, $1.20");
  const neon = screen.getByRole("region", { name: "Neon" });
  expect(neon.textContent).toContain("Free plan");
  expect(neon.textContent).toContain("32 of 1,000 MB");
  expect(neon.textContent).not.toContain("$");
  expect(screen.getByRole("alert").textContent).toContain("Vercel could not be read. It refused the token");
  expect(await screen.findByRole("button", { name: "Turn on" })).toBeTruthy();
});

describe("every other control", () => {
  const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
  const alert = async () => (await screen.findByRole("alert")).textContent;

  it("log: dismisses a question and a card, and shows questions oldest first", async () => {
    const newer = mock.add({ text: "Second?", options: ["Yes", "No"], status: "held" }, 1);
    mock.add({ text: "First?", options: ["Yes", "No"], status: "held", repeats: 2, urgency: "low" }, 9);
    const card = mock.add({ text: "Build done", status: "held", body: "All 318 checks" }, 2);
    open();
    await question("Second?");
    expect(screen.getAllByRole("article", { name: /\?$/ }).map((ask) => within(ask).getByRole("heading").textContent)).toEqual(["First?", "Second?"]);
    expect(screen.getByText("repeated 2 times")).toBeTruthy();
    expect(screen.getByText("low urgency")).toBeTruthy();
    await user.click(within(await question("Second?")).getByRole("button", { name: "Dismiss" }));
    await press("Dismiss Build done");
    await waitFor(() => expect([newer.status, card.status]).toEqual(["dismissed", "dismissed"]));
    expect((await question("Second?")).textContent).toContain("Dismissed without an answer");
  });

  it("log: can take back a choice before it is sent", async () => {
    const card = mock.add({ text: "Delete it?", options: ["Delete", "Keep"], confirm: true, status: "held" });
    open();
    await question("Delete it?");
    await press("Delete");
    await press("Cancel");
    expect(screen.getByRole("button", { name: "Keep" })).toBeTruthy();
    expect(card.status).toBe("held");
  });

  it("log: explains a choice that came too late or was refused", async () => {
    const card = mock.add({ text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
    open();
    await question("Ship it?");
    mock.failNext = { match: "/answer", status: 500 };
    await press("Ship");
    expect(await alert()).toBe("Not sent. Made to fail.");
    card.status = "expired";
    await press("Ship");
    await waitFor(async () => expect(await alert()).toBe("This expired before your choice arrived."));
  });

  it("log: finds an open question older than the newest 50", async () => {
    mock.add({ text: "Old but open?", options: ["Yes", "No"], status: "delivered" }, 100);
    for (let i = 0; i < 50; i++) mock.add({ text: `closed ${i}`, options: ["Yes", "No"], status: "expired" }, i);
    open();
    expect(await question("Old but open?")).toBeTruthy();
  });

  it("log: says when older cards did not load, and loads them on a second try", async () => {
    for (let i = 0; i < 60; i++) mock.add({ text: `card ${i}` }, i);
    open();
    await screen.findByText("card 0");
    mock.failNext = { match: "/v1/log", status: 500 };
    await press("Load older entries");
    expect(await alert()).toBe("Made to fail.");
    await press("Load older entries");
    expect(await screen.findByText("card 59")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says that the server is lost, and that it refused the token", async () => {
    open();
    await screen.findByText("No open questions.");
    vi.stubGlobal("fetch", async () => { throw new TypeError("Failed to fetch"); });
    setHidden(false); // coming back refreshes
    expect(await screen.findByText(/The server did not answer\. Showing what was here at/)).toBeTruthy();
    expect(await screen.findByText("The power switch did not answer.")).toBeTruthy(); // in our words, not the browser's
    vi.stubGlobal("fetch", mock.fetch);
    await press("Try again");
    await waitFor(() => expect(screen.queryByText(/Showing what was here/)).toBeNull());

    mock.failNext = { match: "/v1/status", status: 401 };
    setHidden(false);
    expect(await screen.findByText("The server refused the token. Sign out, then sign in again.")).toBeTruthy();
  });

  it("draws the glasses in green on black", async () => {
    mock.add({ text: "Ship it?", options: ["Yes", "No"], status: "queued" });
    open("");
    const picture = await screen.findByRole("img", { name: /Ship it\?/ });
    const colours = [...picture.querySelectorAll("*")].flatMap((part) => [part.getAttribute("fill"), part.getAttribute("stroke")]);
    expect(new Set(colours.filter(Boolean))).toEqual(new Set(["#000", "#35b85a", "#5dff88"]));
  });

  it("billing: says what is wrong, and asks again", async () => {
    let answer = () => Promise.reject<Response>(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) =>
      new URL(String(input)).pathname === "/api/billing" ? answer() : mock.fetch(input, init));
    open("billing");
    expect(await alert()).toContain("The billing function did not answer.");
    answer = async () => Response.json({ error: "No." }, { status: 401 });
    await press("Ask again");
    await waitFor(async () => expect(await alert()).toContain("refused the token"));
    const empty = { problem: null, plan: null, period: null, project_cents: null, account_due_cents: null, credit: null, usage: [], link: null };
    answer = async () => Response.json({ checked_at: "2026-12-23T12:00:00Z", bills: [
      { ...empty, name: "Vercel", status: "not set up" },
      { ...empty, name: "Fly.io", status: "ok", plan: "Launch", project_cents: null, period: { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" }, link: "https://fly.io/dashboard",
        usage: [{ name: "Traffic", amount: 0.004, unit: "GB", limit: null, cents: null }, { name: "Extra", amount: null, unit: null, limit: null, cents: 250 }] },
    ] });
    await press("Ask again");
    const fly = await screen.findByRole("region", { name: "Fly.io" });
    for (const text of ["No amount given", "Launch", "Dec 1 to Jan 1", "under 0.01 GB", "$2.50"]) expect(fly.textContent).toContain(text);
    expect(within(fly).getByRole("link").getAttribute("href")).toBe("https://fly.io/dashboard");
    expect(screen.getByRole("region", { name: "Vercel" }).textContent).toContain("Not connected.");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

it("billing: shows what the web search and the to-do list used, as DeepSeek counts it, and nothing while it isn't set up", async () => {
  vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) =>
    new URL(String(input)).pathname === "/api/billing" ? Promise.resolve(Response.json({ checked_at: "2026-12-23T12:00:00Z", bills: [] })) : mock.fetch(input, init));
  mock.use.ready = false;
  open("billing");
  await screen.findByText(/^Asked at/);
  await waitFor(() => expect(count("GET /v1/deepseek")).toBe(1));
  const again = () => user.click(screen.getByRole("button", { name: "Ask again" }));
  mock.failNext = { match: "/v1/deepseek", status: 0 };
  await again();
  expect(screen.queryByRole("region", { name: "DeepSeek" })).toBeNull();
  mock.use = { ...mock.use, ready: true, today: { calls: 2, tokens: 1_200 }, month: { calls: 9, input: 8_000, cached: 6_144, output: 700 }, balance: "4.98 USD" };
  await again();
  const bill = await screen.findByRole("region", { name: "DeepSeek" });
  for (const text of ["4.98 USD left", "Tokens today (UTC)1,200 of 50,000", "Calls this month9", "Tokens sent this month8,000", "Of those, cached6,144", "Tokens received this month700"]) expect(bill.textContent).toContain(text);
  expect(bill.textContent).not.toContain("$");
  mock.use.balance = null;
  await again();
  await screen.findByText("Switched off"); // then DeepSeek is not asked
  mock.features = { ...mock.features, todo: true };
  await again();
  await screen.findByText("No balance given");
  mock.failNext = { match: "/v1/deepseek", status: 500 };
  await again();
  expect((await screen.findByRole("alert")).textContent).toBe("DeepSeek could not be read. Made to fail.");
});

describe("trouble with the server's button", () => {
  let answer: (method: string) => Response | Promise<Response>;
  beforeEach(() => {
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (new URL(String(input)).pathname === "/api/power") return answer(init?.method ?? "GET");
      throw new TypeError("Failed to fetch");
    });
  });
  const state = (value: string) => Response.json({ state: value, server: URL_ });

  it("goes back to off when the server could not be started", async () => {
    answer = (method) => (method === "GET" ? state("off") : Response.json({ error: "Fly.io answered with an error (500).", server: URL_ }, { status: 502 }));
    open();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Fly.io answered with an error (500).");
    expect(screen.getByRole("button", { name: "Turn on" })).toBeTruthy();
  });

  it("keeps what the button did when an older check answers late", async () => {
    const late: (() => void)[] = [];
    const reply = () => (count("GET") === 1 ? state("off") : new Promise<Response>((done) => late.push(() => done(state("off")))));
    const asked: string[] = [];
    const count = (method: string) => asked.filter((m) => m === method).length;
    answer = (method) => {
      asked.push(method);
      return method === "GET" ? reply() : Response.json({ error: "Fly.io answered with an error (500).", server: URL_ }, { status: 502 });
    };
    open();
    await waitFor(() => expect(late.length).toBeGreaterThan(0)); // the server is lost, so the switch is checked again
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    await screen.findByRole("alert");
    await act(async () => late.forEach((answerNow) => answerNow()));
    expect(screen.getByRole("alert").textContent).toContain("Fly.io answered with an error (500).");
  });

  it("says where to look when starting takes over a minute", async () => {
    vi.useFakeTimers();
    answer = () => state("starting");
    open();
    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(screen.getByRole("alert").textContent).toContain("Still starting after a minute.");
  });
});

describe("menu and options", () => {
  it("opens every page next to the glasses, which stay, and the glasses for an address from before", async () => {
    open("simulator");
    await screen.findByRole("region", { name: "Glasses" });
    expect(document.title).toBe("Helm");
    await user.type(screen.getByRole("textbox", { name: "Say something" }), "What is");
    const links = within(screen.getByRole("navigation")).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Glasses", "Options", "Log", "Billing"]);
    for (const link of [...links].reverse()) {
      await user.click(link);
      await waitFor(() => expect(link.getAttribute("aria-current")).toBe("page"));
      const name = link.textContent!;
      if (name !== "Glasses") expect(await screen.findByRole("heading", { name })).toBe(document.activeElement);
      expect(document.title).toBe(name === "Glasses" ? "Helm" : `${name} - Helm`);
      await waitFor(() => expect(screen.queryByText("Loading.")).toBeNull());
      expect(screen.getByRole("textbox", { name: "Say something" })).toHaveProperty("value", "What is");
    }
  });

  it("switches at once", async () => {
    open("options");
    const todo = await screen.findByRole("switch", { name: "To-dos" });
    expect(screen.getAllByRole("switch").map((it) => `${it.getAttribute("aria-label")} ${it.lastChild!.textContent}`)).toEqual(["Search Off", "To-dos Off", "Calendar Off", "Clock On", "Watch Off", "Agents On"]);
    await user.click(todo);
    await waitFor(() => expect(todo.getAttribute("aria-checked")).toBe("true"));
    expect(mock.features).toEqual({ search: false, todo: true, calendar: false, clock: true, remote: false, agents: true });
    expect(mock.log.at(-1)).toMatchObject({ what: "feature", note: "todo on" });
  });

  it("has no switches while the server does not say what is on", async () => {
    mock.failNext = { match: "/v1/status", status: 500 };
    open("options");
    expect(await screen.findByText("The server did not say what is on.")).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("leaves a switch as it was when that failed, and says why", async () => {
    open("options");
    mock.use.ready = false;
    const search = await screen.findByRole("switch", { name: "Search" });
    await user.click(search);
    expect((await screen.findByRole("alert")).textContent).toBe("Search was not switched. The web search needs a Tavily key and a DeepSeek key in the server's settings first.");
    expect(search.getAttribute("aria-checked")).toBe("false");
    mock.use.ready = true;
    await user.click(search);
    await waitFor(() => expect(mock.features.search).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
