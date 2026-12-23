import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockServer } from "../mock/api.ts";
import { REPORT_MS } from "../src/activity.tsx";
import { App } from "../src/app.tsx";
import { serverUrl } from "../src/connection.ts";
import { mergeRecent } from "../src/inbox-state.ts";
import { POLL_MS } from "../src/server-state.ts";

const URL_ = "https://helm.example";
let mock: MockServer;
let user: ReturnType<typeof userEvent.setup>;

function open(screenName = "inbox") {
  location.hash = `#/${screenName}`;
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
    expect(await screen.findByRole("heading", { name: "Inbox" })).toBeTruthy();
    expect(localStorage.getItem("helm.connection")).toContain("secret-token");
    for (const [url] of fetch.mock.calls) expect(String(url)).not.toContain("secret-token");

    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(screen.getByRole("heading", { name: "Connect to your server" })).toBeTruthy();
    expect(localStorage.length).toBe(0);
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

    location.hash = "#/gate";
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
    open("studio"); // nothing refreshes here, so the page counts by itself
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
    open("studio");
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

describe("inbox", () => {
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
    expect(screen.getByText("You answered: Wait")).toBeTruthy(); // now under Recent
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
    expect(screen.getByText("quiet hours")).toBeTruthy();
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
  await user.click(screen.getByRole("button", { name: "Load older cards" }));
  expect(await screen.findByText("card 59")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Load older cards" })).toBeNull();
});

describe("card studio", () => {
  it("previews, sends and shows what the gate decided", async () => {
    open("studio");
    await user.type(screen.getByLabelText("Text"), "Build 42 passed. All good");
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Glasses show: Build 42 / passed. All / good");
    expect(screen.getByText("3 lines of 4")).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "High" }));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("On its way to the glasses.")).toBeTruthy();
    expect(screen.getByText("Gate: high urgency")).toBeTruthy();
    expect(mock.cards[0]).toMatchObject({ kind: "info", source: "studio", urgency: "high", status: "queued" });
  });

  it("says when text is cut", async () => {
    open("studio");
    await user.type(screen.getByLabelText("Text"), "one two three four five six seven eight nine ten eleven twelve");
    expect(screen.getByText("Cut: this needs 5 lines and 4 fit. The full text stays in the inbox.")).toBeTruthy();
    expect(screen.getByRole("img").getAttribute("aria-label")).toMatch(/\.\.$/);
  });

  it("does not send a question the server would refuse", async () => {
    open("studio");
    await user.click(screen.getByRole("radio", { name: "Question" }));
    await user.type(screen.getByLabelText("Question", { selector: "textarea" }), "Shall we ship build 42 to everyone right now?");
    expect(screen.getByText("Will be refused: the question needs 4 lines and 3 fit.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
    await user.clear(screen.getByLabelText("Question", { selector: "textarea" }));
    await user.type(screen.getByLabelText("Question", { selector: "textarea" }), "Ship it?");
    await user.type(screen.getByLabelText("Option 2"), "pe, not today");
    expect(screen.getByText(/An option can have 11/)).toBeTruthy();
    await user.clear(screen.getByLabelText("Option 2"));
    await user.type(screen.getByLabelText("Option 2"), "Wait");
    expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Glasses show: Ship it? / > Wait");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText("On its way to the glasses.");
    expect(mock.cards[0]).toMatchObject({ kind: "ask", options: ["Yes", "Wait"], confirm: false });
  });

  it("does not send twice when the first reply was lost", async () => {
    open("studio");
    await user.type(screen.getByLabelText("Text"), "Hi");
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

describe("gate", () => {
  it("reorders and saves rules, leaving out empty conditions", async () => {
    mock.gate.rules = [{ source: "github", action: "drop" }, { urgency: "high", action: "now" }];
    open("gate");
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
    open("webhooks");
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
