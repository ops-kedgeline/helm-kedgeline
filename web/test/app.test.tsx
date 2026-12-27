import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTROLS_DEFAULT } from "../../shared/contract.ts";
import { MockServer } from "../mock/api.ts";
import { REPORT_MS } from "../src/activity.tsx";
import { App } from "../src/app.tsx";
import { serverUrl } from "../src/connection.ts";
import { mergeRecent } from "../src/log-state.ts";
import { POLL_MS } from "../src/server-state.ts";

const URL_ = "https://helm.example";
let mock: MockServer;
let user: ReturnType<typeof userEvent.setup>;

function open(screenName = "log") {
  location.hash = `#/${screenName}`;
  localStorage.setItem("helm.connection", JSON.stringify({ url: URL_, token: "secret-token" }));
  return render(<App />);
}

/** The form that writes a card, next to the practice glasses. */
const composer = async () => within(await screen.findByRole("region", { name: "Send a card or question" }));
const question = (name: string) => screen.findByRole("article", { name });
const count = (route: string) => mock.requests.filter((r) => r === route).length;

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  mock = new MockServer({ token: "secret-token", empty: true });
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
    expect(await screen.findByRole("heading", { name: "Glasses" })).toBeTruthy(); // the first thing you see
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
    expect(await screen.findByRole("button", { name: "Turn on" })).toBeTruthy();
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

describe("power switch", () => {
  let state: string;
  let sent: unknown[];

  /** Vercel's function in front of the mock server, which only answers while it is on. */
  function withSwitch(start: string, server = URL_) {
    state = start;
    sent = [];
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      if (new URL(String(input)).pathname !== "/api/power") {
        if (state !== "on" && server === URL_) throw new TypeError("Failed to fetch");
        return mock.fetch(input, init);
      }
      if (new Headers(init?.headers).get("Authorization") !== "Bearer secret-token") return Response.json({ error: "No." }, { status: 401 });
      if (init?.method === "POST") {
        const { on } = JSON.parse(String(init.body));
        sent.push(on);
        state = on ? "starting" : "off";
      }
      return Response.json({ state, server });
    });
  }

  it("turns the server on, waits for it, and turns it off", async () => {
    mock.add({ kind: "ask", text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
    withSwitch("off");
    open();
    await user.click(await screen.findByRole("button", { name: "Turn on" }));
    expect(await screen.findByText("Server starting")).toBeTruthy();
    expect(screen.queryByRole("article")).toBeNull();
    state = "on";
    expect(await screen.findByText("Server on", {}, { timeout: 4_000 })).toBeTruthy();
    expect(await question("Ship it?")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Turn off" }));
    expect(await screen.findByText("Server off")).toBeTruthy();
    expect(screen.queryByRole("article")).toBeNull();
    expect(sent).toEqual([true, false]);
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

  it("still shows the time while the server is off, and can turn it on from there", async () => {
    withSwitch("off");
    open("glasses");
    expect(await screen.findByText(/^The server is off\./)).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Glasses show: \d\d:\d\d$/ })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Turn on" }));
    state = "on";
    expect(await screen.findByRole("checkbox", { name: "Time" }, { timeout: 15_000 })).toBeTruthy();
  });

  it("notices when the server turned itself off", async () => {
    withSwitch("on");
    open();
    expect(await screen.findByText("Server on")).toBeTruthy();
    expect(await screen.findByText("No open questions.")).toBeTruthy();
    state = "off";
    setHidden(true);
    setHidden(false);
    expect(await screen.findByRole("button", { name: "Turn on" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reports what you do, on every screen, but not a page that is only open", async () => {
    vi.useFakeTimers();
    const reports = () => count("POST /v1/active");
    const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    open();
    await later(120_000);
    expect(count("GET /v1/status")).toBeGreaterThan(5); // it does refresh
    expect(reports()).toBe(1); // opening it

    fireEvent.keyDown(document.body);
    fireEvent.pointerDown(document.body);
    fireEvent.wheel(document.body);
    expect(reports()).toBe(2);
    await later(120_000);
    expect(reports()).toBe(3); // the last of them, once

    location.hash = "#/events";
    await later(REPORT_MS);
    fireEvent.pointerDown(document.body);
    expect(reports()).toBe(4);
    await later(120_000);
    act(() => setHidden(true));
    await later(REPORT_MS);
    expect(reports()).toBe(4);
    act(() => setHidden(false));
    expect(reports()).toBe(5);
  });

  it("counts down to the turn-off, starts again when you do something, and shows when it is off", async () => {
    vi.useFakeTimers();
    const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const timer = () => screen.getByRole("timer").textContent;
    withSwitch("on");
    mock.offInS = 300;
    open("billing"); // nothing refreshes here, so the page counts by itself
    await later(1_000);
    expect(timer()).toBe("Turns off in 4:59 if unused");
    await later(100_000);
    expect(timer()).toBe("Turns off in 3:19 if unused");
    fireEvent.pointerDown(document.body);
    await later(1_000);
    expect(timer()).toMatch(/4:59|5:00/);

    // Used on another device: the page asks at the end, and goes on with what the server says.
    mock.offInS = 200;
    await later(304_000);
    await later(1_000); // React applies the reply between the two
    expect(timer()).toMatch(/Turns off in 3:/);

    state = "off";
    await later(215_000);
    expect(screen.queryByRole("timer")).toBeNull();
    expect(screen.getByRole("button", { name: "Turn on" })).toBeTruthy();
  });

  it("shows no countdown when the server stays on", async () => {
    withSwitch("on");
    open();
    expect(await screen.findByText("No open questions.")).toBeTruthy();
    expect(await screen.findByText("Server on")).toBeTruthy();
    expect(screen.queryByRole("timer")).toBeNull();
  });

  it("finds out that the server is off when you do something", async () => {
    vi.useFakeTimers();
    const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    withSwitch("on");
    open("billing");
    await later(REPORT_MS);
    expect(screen.getByText("Server on")).toBeTruthy();
    state = "off";
    await later(REPORT_MS);
    expect(screen.getByText("Server on")).toBeTruthy(); // nothing asked yet
    fireEvent.pointerDown(document.body);
    await later(100);
    expect(screen.getByRole("button", { name: "Turn on" })).toBeTruthy();
  });

  it("hides the switch when it belongs to another server", async () => {
    withSwitch("off", "https://other.example");
    open();
    expect(await screen.findByText("No open questions.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
  });
});

describe("log", () => {
  it("answers a question at once and keeps it in place", async () => {
    const card = mock.add({ kind: "ask", text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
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
    const card = mock.add({ kind: "ask", text: "Delete it?", options: ["Delete", "Keep"], confirm: true, status: "queued" });
    open();
    const ask = await question("Delete it?");
    await user.click(within(ask).getByRole("button", { name: "Delete" }));
    expect(card.status).toBe("queued");
    expect(within(ask).getByRole("button", { name: "Cancel" })).toBe(document.activeElement);
    await user.click(within(ask).getByRole("button", { name: "Yes, send Delete" }));
    await waitFor(() => expect(card).toMatchObject({ status: "answered", answer: 0 }));
  });

  it("explains when the glasses answered first", async () => {
    const card = mock.add({ kind: "ask", text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
    open();
    const ask = await question("Ship it?");
    Object.assign(card, { status: "answered", answer: 0, answered_via: "glasses" });
    await user.click(within(ask).getByRole("button", { name: "Wait" }));
    expect((await within(ask).findByRole("alert")).textContent).toContain("You had already answered this on the glasses. That answer stands.");
    expect(ask.textContent).toContain("Answered on the glasses: Ship");
    expect(ask.textContent).not.toContain("You answered: Wait");
  });

  it("puts the question back when the answer did not get through", async () => {
    mock.add({ kind: "ask", text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
    open();
    const ask = await question("Ship it?");
    mock.failNext = { match: "/answer", status: 0 };
    await user.click(within(ask).getByRole("button", { name: "Ship" }));
    expect((await within(ask).findByRole("alert")).textContent).toContain("may not have been sent");
    await user.click(within(ask).getByRole("button", { name: "Ship" }));
    await waitFor(() => expect(mock.cards[0].status).toBe("answered"));
    expect(within(ask).queryByRole("alert")).toBeNull();
  });

  it("filters to dropped cards, with the gate's reason", async () => {
    mock.add({ text: "Kept", status: "held", gate_reason: "held: quiet hours" });
    mock.add({ text: "Thrown away", status: "dropped", gate_reason: "dropped: rule 1" });
    open();
    await screen.findByText("Kept");
    expect(screen.getByText("Held: quiet hours")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Dropped" }));
    expect(await screen.findByText("rule 1")).toBeTruthy();
    expect(screen.queryByText("Kept")).toBeNull();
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

  it("keeps older pages when a fresh first page arrives", () => {
    const at = (n: number) => ({ ...mock.add({ text: `${n}` }), id: `${n}`, created_at: new Date(n).toISOString() });
    const [a, b, c, d, e] = [5, 4, 3, 2, 1].map(at);
    const ids = (cards: { id: string }[]) => cards.map((card) => card.id);
    expect(ids(mergeRecent([b, c, d, e], [a, b], 2))).toEqual(["5", "4", "3", "2", "1"]);
    expect(ids(mergeRecent([d, e], [a, b], 2))).toEqual(["5", "4"]); // a gap: 3 would be missing
    const closed = { ...a, status: "dismissed" as const };
    expect(mergeRecent([closed], [{ ...a, status: "held" }], 50)[0].status).toBe("dismissed");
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

it("loads older held cards on request", async () => {
  for (let i = 0; i < 60; i++) mock.add({ text: `card ${i}` }, i);
  open();
  await user.click(await screen.findByRole("button", { name: "Held" }));
  await screen.findByText("card 0");
  await user.click(await screen.findByRole("button", { name: "Load older entries" }));
  expect(await screen.findByText("card 59")).toBeTruthy();
});

it("writes the log by day, with what was said, remarks and drills", async () => {
  mock.add({ text: "Build done", source: "ci", body: "All 318 checks", status: "held", gate_reason: "held: quiet hours" }, 2 * 24 * 60);
  mock.write("shown", { card: mock.cards[0], drill: true });
  open();
  await screen.findByText("Shown on the glasses");
  const [today, before] = [...document.querySelectorAll<HTMLElement>(".day")];
  expect(today.textContent).toContain("simulated");
  expect(before.textContent).not.toContain("simulated");
  expect(before.textContent).toContain("Held: quiet hours");
  expect(within(before).getByText("All 318 checks")).toBeTruthy();
  expect(within(today).queryByText("All 318 checks")).toBeNull();
  mock.failNext = { match: "/dismiss", status: 500 };
  await user.click(screen.getByRole("button", { name: "Dismiss Build done" }));
  expect((await within(before).findByRole("alert")).textContent).toBe("Not sent. Made to fail.");
});

describe("writing a card", () => {
  it("previews, sends and says why it lights up or waits", async () => {
    open("simulator");
    const form = await composer();
    await user.type(form.getByLabelText("Text"), "Build 42 passed. All good");
    expect(form.getByRole("img").getAttribute("aria-label")).toBe("Glasses show: Build 42 passed. All / good");
    expect(screen.getByText("2 lines of 4")).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "High" }));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("On its way to the glasses.")).toBeTruthy();
    expect(screen.getByText("Why: high urgency")).toBeTruthy();
    expect(mock.cards[0]).toMatchObject({ kind: "info", source: "simulator", urgency: "high", status: "queued" });
  });

  it("says when text is cut", async () => {
    open("simulator");
    const form = await composer();
    await user.type(form.getByLabelText("Text"), "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen");
    expect(screen.getByText("Cut: this needs 5 lines and 4 fit. The full text stays in the log.")).toBeTruthy();
    expect(form.getByRole("img").getAttribute("aria-label")).toMatch(/\.\.$/);
  });

  it("does not send a question the server would refuse", async () => {
    open("simulator");
    const form = await composer();
    await user.click(screen.getByRole("radio", { name: "Question" }));
    await user.type(form.getByLabelText("Question", { selector: "textarea" }), "Shall we ship build 42 to everyone right now, or wait for Ana?");
    expect(screen.getByText("Will be refused: the question needs 4 lines and 3 fit.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
    await user.clear(form.getByLabelText("Question", { selector: "textarea" }));
    await user.type(form.getByLabelText("Question", { selector: "textarea" }), "Ship it?");
    await user.type(form.getByLabelText("Option 2"), "pe, not today");
    expect(screen.getByText(/An option can have 11/)).toBeTruthy();
    await user.clear(form.getByLabelText("Option 2"));
    await user.type(form.getByLabelText("Option 2"), "Wait");
    expect(form.getByRole("img").getAttribute("aria-label")).toBe("Glasses show: Ship it? / > Wait");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("On its way to the glasses.");
    expect(mock.cards[0]).toMatchObject({ kind: "ask", options: ["Yes", "Wait"], confirm: false });
  });

  it("starts from an example, which replaces what was there", async () => {
    open("simulator");
    const form = await composer();
    expect(form.queryByRole("img")).toBeNull(); // nothing to show yet
    await user.type(form.getByLabelText("Text"), "Hello");
    await user.click(form.getByRole("button", { name: "Question to confirm" }));
    expect(form.getByRole("img").getAttribute("aria-label")).toBe("Glasses show: Delete the old / backups? / > Delete");
    await user.click(form.getByRole("button", { name: "Urgent card" }));
    expect(form.getByRole("img").getAttribute("aria-label")).toBe("Glasses show: Site is down since / 9:40");
    await user.click(form.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mock.cards[0]).toMatchObject({ kind: "info", urgency: "high", confirm: false, options: [] }));
  });

  it("does not send twice when the first reply was lost", async () => {
    open("simulator");
    const form = await composer();
    await user.type(form.getByLabelText("Text"), "Hi");
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      await mock.fetch(...args);
      throw new TypeError("Failed to fetch");
    });
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Not sent. The server did not answer.")).toBeTruthy();
    vi.stubGlobal("fetch", mock.fetch);
    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/^Held until/);
    expect(mock.cards).toHaveLength(1);
  });
});

describe("what may light up", () => {
  it("reorders and saves rules, leaving out empty conditions", async () => {
    mock.gate.rules = [{ source: "github", action: "drop" }, { urgency: "high", action: "now" }];
    open("events");
    await user.click(await screen.findByRole("button", { name: "Move rule 2 up" }));
    await user.click(screen.getByRole("button", { name: "Add a rule" }));
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Quiet hours" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(mock.gate.rules).toEqual([{ urgency: "high", action: "now" }, { source: "github", action: "drop" }, { action: "hold" }]);
    expect(mock.gate.quiet).toMatchObject({ start: "22:00", end: "07:00" });
  });
});

describe("glasses", () => {
  const preview = () => screen.getByRole("img", { name: /^Glasses/ }).getAttribute("aria-label");

  it("shows the choices as the glasses will, and saves them", async () => {
    mock.add({ text: "Held", status: "held" });
    mock.device.battery = 64;
    open("glasses");
    await screen.findByRole("checkbox", { name: "Time" });
    expect(preview()).toMatch(/^Glasses show: \d\d:\d\d, battery 64%, 1 waiting$/);
    await user.click(screen.getByRole("checkbox", { name: "Battery" }));
    await user.click(screen.getByRole("checkbox", { name: /every full and half hour/ }));
    await user.selectOptions(screen.getByLabelText("Clock"), "12");
    await user.selectOptions(screen.getByLabelText("Timezone"), "Asia/Tokyo");
    const there = new Date().toLocaleTimeString("en-US", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M/, "");
    expect(preview()).toBe(`Glasses show: ${there}, 1 waiting`);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/^Saved\./)).toBeTruthy();
    expect(mock.watch).toEqual({ time: true, hours24: false, battery: false, waiting: true, chime: false, timezone: "Asia/Tokyo", controls: CONTROLS_DEFAULT });
    expect(mock.log.at(-1)!.what).toBe("watch");
  });

  it("lets every press and tap be chosen, while the button can still do what it must", async () => {
    mock.features = { ...mock.features, taps: true };
    open("glasses");
    await waitFor(() => expect(screen.getByLabelText("Tap")).toHaveProperty("disabled", false));
    expect(screen.queryByRole("button", { name: "Use the standard controls" })).toBeNull();
    await user.selectOptions(screen.getByLabelText("Hold"), "Back");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("The button needs a way to speak and choose. Taps can't answer questions.");
    expect(mock.watch.controls).toEqual(CONTROLS_DEFAULT);
    await user.selectOptions(screen.getByLabelText("Press twice"), "Speak");
    await user.selectOptions(screen.getByLabelText("Tap"), "Speak");
    await user.selectOptions(screen.getByLabelText("Tap three times"), "Nothing");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/^Saved\./)).toBeTruthy();
    expect(mock.watch.controls).toEqual({ press: "next", hold: "back", double_press: "speak", tap: "speak", double_tap: "next", triple_tap: "none" });
    await user.click(screen.getByRole("button", { name: "Use the standard controls" }));
    expect(screen.getByLabelText("Hold")).toHaveProperty("value", "speak");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
  });

  it("says where to switch taps on, and keeps their choices meanwhile", async () => {
    open("glasses");
    expect(await screen.findByLabelText("Tap twice")).toMatchObject({ disabled: true, value: "next" });
    expect(screen.getByText(/^Taps are off\. Switch them on/).querySelector("a")!.getAttribute("href")).toBe("#/events");
  });

  it("offers this browser's timezone, and undoes", async () => {
    mock.watch = { ...mock.watch, timezone: "Asia/Tokyo" };
    open("glasses");
    await user.click(await screen.findByRole("button", { name: "Use that" }));
    expect(screen.queryByRole("button", { name: "Use that" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Undo changes" }));
    expect(screen.getByLabelText("Timezone")).toHaveProperty("value", "Asia/Tokyo");
    expect(screen.queryByText("Not saved yet")).toBeNull();
  });

  it("wants at least one thing to show, and says when loading or saving fails", async () => {
    mock.watch = { ...mock.watch, battery: false, waiting: false };
    mock.failNext = { match: "/v1/drill/watch", status: 500 };
    open("glasses");
    expect((await screen.findByRole("alert")).textContent).toContain("The settings could not be loaded. Made to fail.");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await user.click(await screen.findByRole("checkbox", { name: "Time" }));
    expect(preview()).toBe("Glasses are dark");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Choose at least one thing to show.");
    await user.click(screen.getByRole("checkbox", { name: "Battery" }));
    mock.failNext = { match: "PUT /v1/watch", status: 500 };
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Not saved. Made to fail.");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/^Saved\./)).toBeTruthy();
    expect(mock.watch).toMatchObject({ time: false, battery: true });
  });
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

describe("webhooks", () => {
  it("shows the URL once and deletes only after confirmation", async () => {
    open("events");
    await user.type(await screen.findByLabelText("Name"), "github");
    await user.click(screen.getByRole("button", { name: "Create" }));
    const url = (await screen.findByLabelText("Webhook URL")) as HTMLInputElement;
    expect(url.value).toMatch(new RegExp(`^${URL_}/hooks/[^/]+/[0-9a-f]{32}$`));
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Copied")).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe(url.value);
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("Webhook URL")).toBeNull();

    await user.click(await screen.findByRole("button", { name: "Delete github" }));
    expect(mock.hooks).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Yes, delete" }));
    expect(await screen.findByText("No webhooks yet.")).toBeTruthy();
    expect(mock.hooks).toHaveLength(0);
  });
});

describe("every other control", () => {
  const press = async (name: string) => user.click(await screen.findByRole("button", { name }));
  const alert = async () => (await screen.findByRole("alert")).textContent;
  const type = async (label: string, text: string) => {
    await user.clear(screen.getByLabelText(label));
    await user.type(screen.getByLabelText(label), text);
  };

  it("log: dismisses a question and a card, and shows questions oldest first", async () => {
    const newer = mock.add({ kind: "ask", text: "Second?", options: ["Yes", "No"], status: "held" }, 1);
    mock.add({ kind: "ask", text: "First?", options: ["Yes", "No"], status: "queued" }, 9);
    const card = mock.add({ text: "Build done", status: "held", repeats: 2, urgency: "low", body: "All 318 checks" }, 2);
    open();
    await question("Second?");
    expect(screen.getAllByRole("article").map((ask) => within(ask).getByRole("heading").textContent)).toEqual(["First?", "Second?"]);
    await press("Held");
    expect(await screen.findByText("repeated 2 times")).toBeTruthy();
    await press("Everything");
    await user.click(within(await question("Second?")).getByRole("button", { name: "Dismiss" }));
    await press("Dismiss Build done");
    await waitFor(() => expect([newer.status, card.status]).toEqual(["dismissed", "dismissed"]));
    expect((await question("Second?")).textContent).toContain("Dismissed without an answer");
  });

  it("log: can take back a choice before it is sent", async () => {
    const card = mock.add({ kind: "ask", text: "Delete it?", options: ["Delete", "Keep"], confirm: true, status: "queued" });
    open();
    await question("Delete it?");
    await press("Delete");
    await press("Cancel");
    expect(screen.getByRole("button", { name: "Keep" })).toBeTruthy();
    expect(card.status).toBe("queued");
  });

  it("log: explains a choice that came too late or was refused", async () => {
    const card = mock.add({ kind: "ask", text: "Ship it?", options: ["Ship", "Wait"], status: "delivered" });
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
    mock.add({ kind: "ask", text: "Old but open?", options: ["Yes", "No"], status: "delivered" }, 100);
    for (let i = 0; i < 50; i++) mock.add({ kind: "ask", text: `closed ${i}`, options: ["Yes", "No"], status: "expired" }, i);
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

  it("glasses: shows their state, a lost server, and a refused token", async () => {
    mock.device = { battery: 15, last_seen_at: new Date(Date.now() - 180_000).toISOString() };
    open("glasses");
    const strip = await screen.findByRole("list", { name: "Status" });
    expect(strip.textContent).toContain("Battery 15%, low");
    expect(strip.textContent).toContain("Seen 3 min ago");

    const lost = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    vi.stubGlobal("fetch", lost);
    setHidden(false); // coming back refreshes
    expect(await screen.findByText(/The server did not answer\. Showing what was here at/)).toBeTruthy();
    expect(await screen.findByText("The power switch did not answer.")).toBeTruthy(); // in our words, not the browser's
    vi.stubGlobal("fetch", mock.fetch);
    await press("Try again");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    mock.failNext = { match: "/v1/status", status: 401 };
    setHidden(false);
    expect(await alert()).toContain("The server refused the token. Sign out, then");
  });

  it("simulator: edits options, previews each screen, and names the source", async () => {
    mock.gate.rules = [{ source: "deploys", action: "hold" }];
    open("simulator");
    const form = await composer();
    const shows = () => form.getByRole("img").getAttribute("aria-label");
    await user.click(screen.getByRole("radio", { name: "Question" }));
    await user.type(screen.getByLabelText("Question", { selector: "textarea" }), "Ship it?");
    await press("Add a third option");
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true); // it is still empty
    await press("Remove");
    await press("Add a third option");
    await user.type(screen.getByLabelText("Option 3"), "Later");
    expect(shows()).toBe("Glasses show: Ship it? / > Later");
    await user.click(screen.getByLabelText("Option 1"));
    expect(shows()).toBe("Glasses show: Ship it? / > Yes");
    await user.click(within(screen.getByRole("group", { name: "Screen to preview" })).getByRole("button", { name: "No" }));
    expect(shows()).toBe("Glasses show: Ship it? / > No");
    await user.click(screen.getByRole("checkbox", { name: "Needs a second long press to confirm" }));
    await press("Confirm");
    expect(shows()).toContain("Yes");
    expect(shows()).not.toContain("Ship it?");
    await user.click(screen.getByRole("radio", { name: "Low" }));
    await type("Source", "deploys");
    await press("Send");
    expect(await screen.findByText("Held until you next press the button on the glasses.")).toBeTruthy();
    expect(mock.cards[0]).toMatchObject({ options: ["Yes", "No", "Later"], confirm: true, urgency: "low", source: "deploys" });
  });

  it("simulator: says when a card is dropped or has characters the glasses lack", async () => {
    mock.gate.rules = [{ action: "drop" }];
    open("simulator");
    await composer();
    await user.type(screen.getByLabelText("Text"), "Done 漢字");
    expect(screen.getByText(/^2 characters are not in the glasses' font/)).toBeTruthy();
    await press("Send");
    expect(await screen.findByText("Dropped. It will not reach the glasses.")).toBeTruthy();
  });

  it("simulator: paints the preview in green on black", async () => {
    const image = { data: new Uint8ClampedArray(256 * 256 * 4) };
    const putImageData = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ createImageData: () => image, putImageData } as never);
    open("simulator");
    await composer();
    await user.type(screen.getByLabelText("Text"), "Hi");
    expect(putImageData).toHaveBeenLastCalledWith(image, 0, 0);
    const channel = (n: number) => image.data.filter((_, i) => i % 4 === n);
    expect(new Set(channel(1))).toEqual(new Set([0, 255]));
    expect(new Set([...channel(0), ...channel(2)])).toEqual(new Set([0]));
    expect(new Set(channel(3))).toEqual(new Set([255]));
    vi.restoreAllMocks();
  });

  it("events: edits every field, moves and removes rules, and undoes", async () => {
    mock.gate = { rules: [{ action: "hold" }, { source: "ci", action: "now" }], quiet: { start: "22:00", end: "07:00", timezone: "Mars/Base" }, max_now_per_hour: 12 };
    open("events");
    expect(await screen.findByText("Matches everything, so the rules below it never run.")).toBeTruthy();
    await press("Move rule 1 down");
    await press("Undo changes");
    expect(screen.queryByText("Not saved yet")).toBeNull();
    await press("Remove rule 1");
    await type("Source", " github ");
    await type("Contains", "failed");
    await user.selectOptions(screen.getByLabelText("Urgency"), "high");
    await user.selectOptions(screen.getByLabelText("Then"), "drop");
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "23:30" } });
    fireEvent.change(screen.getByLabelText("Until"), { target: { value: "06:15" } });
    expect(screen.getByLabelText("Timezone")).toHaveProperty("value", "Mars/Base"); // kept, though we do not know it
    await user.selectOptions(screen.getByLabelText("Timezone"), "UTC");
    await type("Most cards shown per hour", "5");
    await press("Save");
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(mock.gate).toEqual({
      rules: [{ source: "github", contains: "failed", urgency: "high", action: "drop" }],
      quiet: { start: "23:30", end: "06:15", timezone: "UTC" }, max_now_per_hour: 5,
    });
  });

  it("events: refuses settings that make no sense, and keeps edits when saving fails", async () => {
    mock.failNext = { match: "/v1/gate", status: 500 };
    open("events");
    expect(await alert()).toContain("The limits could not be loaded. Made to fail.");
    await press("Try again");
    await user.click(await screen.findByRole("checkbox", { name: "Quiet hours" }));
    fireEvent.change(screen.getByLabelText("Until"), { target: { value: "22:00" } });
    await press("Save");
    expect(await alert()).toBe("Quiet hours start and end at the same time.");
    fireEvent.change(screen.getByLabelText("Until"), { target: { value: "" } });
    await press("Save");
    expect(await alert()).toBe("Give quiet hours a start and an end.");
    await user.click(screen.getByRole("checkbox", { name: "Quiet hours" }));
    await user.clear(screen.getByLabelText("Most cards shown per hour"));
    await press("Save");
    expect(await alert()).toBe("The hourly limit must be a whole number, 0 or more.");
    expect(count("PUT /v1/gate")).toBe(0);
    await type("Most cards shown per hour", "3");
    mock.failNext = { match: "PUT /v1/gate", status: 500 };
    await press("Save");
    expect(await alert()).toBe("Not saved. Made to fail.");
    await press("Save");
    await screen.findByText("Saved");
    expect(mock.gate.max_now_per_hour).toBe(3);
  });

  it("webhooks: sends the template, and recovers from every failure", async () => {
    mock.failNext = { match: "/v1/hooks", status: 500 };
    open("events");
    expect(await alert()).toContain("The webhooks could not be loaded. Made to fail.");
    await press("Try again");
    await screen.findByText("No webhooks yet.");
    await type("Name", "ci");
    fireEvent.change(screen.getByLabelText("Card text (optional)"), { target: { value: " {{action}} " } });
    mock.failNext = { match: "POST /v1/hooks", status: 500 };
    await press("Create");
    expect(await alert()).toBe("Not created. Made to fail.");
    await press("Create");
    const address = await screen.findByLabelText("Webhook URL");
    expect(mock.hooks[0]).toMatchObject({ name: "ci", template: "{{action}}" });
    fireEvent.focus(address);
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("not allowed"));
    await press("Copy");
    expect(await screen.findByText("Could not copy. Select the URL and copy it yourself.")).toBeTruthy();

    await press("Delete ci");
    await press("Cancel");
    await press("Delete ci");
    mock.failNext = { match: "DELETE /v1/hooks", status: 500 };
    await press("Yes, delete");
    expect(await alert()).toBe("Not deleted. Made to fail.");
    expect(mock.hooks).toHaveLength(1);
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

it("billing: shows what Helm's own agent used, as DeepSeek counts it, and nothing while it isn't set up", async () => {
  vi.stubGlobal("fetch", (input: string | URL, init?: RequestInit) =>
    new URL(String(input)).pathname === "/api/billing" ? Promise.resolve(Response.json({ checked_at: "2026-12-23T12:00:00Z", bills: [] })) : mock.fetch(input, init));
  open("billing");
  await screen.findByText(/^Asked at/);
  await waitFor(() => expect(count("GET /v1/helper")).toBe(1));
  const again = () => user.click(screen.getByRole("button", { name: "Ask again" }));
  mock.failNext = { match: "/v1/helper", status: 0 };
  await again();
  expect(screen.queryByRole("region", { name: "DeepSeek" })).toBeNull();
  mock.helper = { ...mock.helper, ready: true, today: { calls: 2, tokens: 1_200 }, month: { calls: 9, input: 8_000, cached: 6_144, output: 700 }, balance: "4.98 USD" };
  await again();
  const bill = await screen.findByRole("region", { name: "DeepSeek" });
  for (const text of ["4.98 USD left", "Tokens today (UTC)1,200 of 50,000", "Calls this month9", "Tokens sent this month8,000", "Of those, cached6,144", "Tokens received this month700"]) expect(bill.textContent).toContain(text);
  expect(bill.textContent).not.toContain("$");
  mock.helper.balance = null;
  await again();
  await screen.findByText("Switched off"); // then DeepSeek is not asked
  mock.features = { ...mock.features, helper: true };
  await again();
  await screen.findByText("No balance given");
  mock.failNext = { match: "/v1/helper", status: 500 };
  await again();
  expect((await screen.findByRole("alert")).textContent).toBe("DeepSeek could not be read. Made to fail.");
});

describe("power switch trouble", () => {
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

describe("menu and switches", () => {
  it("opens every screen, and the glasses for an address from before", async () => {
    open("studio");
    expect(await screen.findByRole("heading", { name: "Glasses" })).toBeTruthy();
    const links = within(screen.getByRole("navigation")).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Glasses", "Log", "Event manager", "Simulator", "Billing"]);
    for (const link of links) {
      await user.click(link);
      await waitFor(() => expect(link.getAttribute("aria-current")).toBe("page"));
      await waitFor(() => expect(screen.queryByText("Loading.")).toBeNull());
    }
  });

  it("switches at once, and hides the webhooks while they are off", async () => {
    open("events");
    expect(await screen.findByRole("heading", { name: "Your webhooks" })).toBeTruthy();
    expect(screen.getAllByRole("switch").map((it) => it.getAttribute("aria-label"))).toEqual(["Agents", "Webhooks", "To-do list", "Helm's own agent", "Taps on the frame"]);
    await user.click(screen.getByRole("switch", { name: "Webhooks" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Your webhooks" })).toBeNull());
    expect(screen.getByRole("switch", { name: "Webhooks" })).toHaveProperty("checked", false);
    expect(mock.features).toEqual({ agents: true, webhooks: false, todo: false, helper: false, taps: false });
    expect(mock.log.at(-1)).toMatchObject({ what: "feature", note: "webhooks off" });
    await user.click(screen.getByRole("switch", { name: "Webhooks" }));
    expect(await screen.findByRole("heading", { name: "Your webhooks" })).toBeTruthy();
  });

  it("leaves the switch as it was when that failed", async () => {
    open("events");
    const agents = await screen.findByRole("switch", { name: "Agents" });
    mock.failNext = { match: "PUT /v1/features", status: 500 };
    await user.click(agents);
    expect((await screen.findByRole("alert")).textContent).toBe("Agents was not switched. Made to fail.");
    expect(screen.getByRole("switch", { name: "Agents" })).toHaveProperty("checked", true);
  });

  it("says why Helm's own agent can't be switched on", async () => {
    open("events");
    await user.click(await screen.findByRole("switch", { name: "Helm's own agent" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Helm's own agent was not switched. Helm's own agent needs a DeepSeek key in the server's settings first.");
    mock.helper.ready = true;
    await user.click(screen.getByRole("switch", { name: "Helm's own agent" }));
    await waitFor(() => expect(mock.features.helper).toBe(true));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
