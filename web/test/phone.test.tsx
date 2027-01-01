import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MockServer } from "../mock/api.ts";
import { App } from "../src/app.tsx";

configure({ asyncUtilTimeout: 5_000 }); // one second is too short on GitHub's machines

const URL_ = "https://helm.example";
let mock: MockServer;
let shape: { phone: boolean; sideways: boolean; angle: number };
let turned: Set<() => void>;

function open(hash = "", token = "secret-token") {
  location.hash = hash;
  localStorage.setItem("helm.connection", JSON.stringify({ url: URL_, token }));
  return render(<App />);
}
/** Turns the phone, or makes the window wider. */
function turn(to: Partial<typeof shape>) {
  Object.assign(shape, to);
  act(() => turned.forEach((changed) => changed()));
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const book = () => document.querySelector(".book")!.className.split(" ").slice(1).filter(Boolean);
const cover = () => screen.getByRole("banner", { hidden: true });
const isOpen = () => !cover().hasAttribute("inert");
const lens = () => within(screen.getByRole("region", { name: "Glasses" }));
const shows = (text: string) => waitFor(() => expect(lens().getByRole("img").getAttribute("aria-label")).toContain(text), { timeout: 5_000 });

/** happy-dom changes the address later than a browser does. */
async function menu() {
  press("Menu");
  await waitFor(() => expect(isOpen()).toBe(true));
}
async function go(name: string) {
  const { hash } = within(cover()).getByRole<HTMLAnchorElement>("link", { name });
  await act(async () => {
    location.hash = hash;
    dispatchEvent(new Event("hashchange"));
  });
}

beforeEach(() => {
  mock = new MockServer("secret-token");
  vi.stubGlobal("fetch", mock.fetch);
  shape = { phone: true, sideways: false, angle: 0 };
  turned = new Set();
  const listen = {
    addEventListener: (_: string, changed: () => void) => turned.add(changed),
    removeEventListener: (_: string, changed: () => void) => turned.delete(changed),
  };
  vi.stubGlobal("matchMedia", (query: string) => ({ ...listen, matches: query.includes("orientation") ? shape.sideways : shape.phone }));
  Object.defineProperty(window.screen, "orientation", { configurable: true, value: { ...listen, get angle() { return shape.angle; } } });
});
afterEach(() => {
  cleanup();
  expect(turned.size).toBe(0);
  vi.unstubAllGlobals();
  localStorage.clear();
  location.hash = "";
});

it("starts with the glasses, their buttons and the text bar, and they are on", async () => {
  mock.features.remote = true;
  open();
  expect(await screen.findByRole("region", { name: "Glasses" })).toBeTruthy();
  const main = within(screen.getByRole("main"));
  expect(main.getAllByRole("button").map((button) => button.textContent)).toEqual(["Back", "Send", "Choose", "Next"]);
  expect(main.queryAllByRole("link")).toEqual([]);
  expect(main.queryByRole("heading")).toBeNull();
  expect(document.title).toBe("Helm");
  expect([isOpen(), book()]).toEqual([false, ["phone"]]);

  mock.add({ text: "Ship it?", options: ["Ship it", "Wait"], status: "queued" });
  await shows("> Ship it / Wait");
  mock.presses.push({ id: 1, move: "next" }); // from the watch
  await shows("Ship it / > Wait");
  expect(mock.requests.some((request) => request.includes("/v1/log"))).toBe(false); // nothing here shows it
});

it("opens the menu with the wheel, which then goes one step back at a time", async () => {
  open();
  await screen.findByRole("region", { name: "Glasses" });
  await menu();
  expect(screen.getByRole("main", { hidden: true }).hasAttribute("inert")).toBe(true);
  expect(within(cover()).getAllByRole("link").map((a) => a.textContent)).toEqual(["Options", "Log", "Billing"]);
  expect(within(cover()).getByRole("button", { name: "Sign out" })).toBeTruthy();

  await go("Options");
  expect(await screen.findAllByRole("switch")).toHaveLength(6);
  press("Back to the menu");
  await go("Billing");
  expect(await screen.findByRole("heading", { name: "Billing" })).toBeTruthy();
  expect([isOpen(), book()]).toEqual([false, ["phone", "with-page"]]);
  expect(lens().getByRole("button", { name: "Next" })).toBeTruthy(); // the glasses stay
  press("Back to the menu");
  expect([isOpen(), location.hash]).toEqual([true, "#/menu"]);
  expect(screen.queryByRole("heading", { name: "Billing" })).toBeNull();
  press("Back to the glasses");
  expect([isOpen(), location.hash]).toEqual([false, "#/"]);
});

it("closes the menu with Escape too, and does nothing with it elsewhere", async () => {
  open("#/menu");
  await waitFor(() => expect(isOpen()).toBe(true));
  fireEvent.keyDown(cover(), { key: "Tab" });
  expect(isOpen()).toBe(true);
  fireEvent.keyDown(cover(), { key: "Escape" });
  expect([isOpen(), location.hash]).toEqual([false, "#/"]);
  fireEvent.keyDown(lens().getByRole("textbox"), { key: "Escape" });
  expect(isOpen()).toBe(false);
});

it("gives the display the whole width on its side, with the buttons away from the camera", async () => {
  open();
  await screen.findByRole("region", { name: "Glasses" });
  const buttons = () => lens().getAllByRole("button").map((button) => button.textContent);
  turn({ sideways: true, angle: 90 });
  expect(book()).toEqual(["phone", "sideways"]);
  expect(buttons()).toEqual(["Back", "Choose", "Next", "Say"]);
  expect(lens().queryByRole("textbox")).toBeNull();
  turn({ angle: 270 });
  expect(book()).toEqual(["phone", "sideways", "turned-right"]);
  turn({ sideways: false, angle: 0 });
  expect(book()).toEqual(["phone"]);
  expect(buttons()).toEqual(["Back", "Send", "Choose", "Next"]);
});

it("becomes the ordinary page when there is room for it", async () => {
  open("#/menu");
  await screen.findByRole("region", { name: "Glasses" });
  turn({ phone: false });
  expect(screen.queryByRole("button", { name: /^Menu|^Back to/ })).toBeNull();
  expect(screen.getByRole("link", { name: "Glasses" }).getAttribute("aria-current")).toBe("page");
  expect([isOpen(), screen.getByRole("main").hasAttribute("inert"), book()]).toEqual([true, false, []]);
});

it("says when the server is lost", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
  open();
  expect(await within(await screen.findByRole("main")).findByText(/Trying again\.$/)).toBeTruthy();
});

it("says when the token is refused", async () => {
  open("", "old-token");
  expect(await within(screen.getByRole("main")).findByText("The server refused the token. Sign out, then sign in again.")).toBeTruthy();
});

it("can turn the server on", async () => {
  vi.stubGlobal("fetch", async (input: string | URL) => {
    if (new URL(String(input)).pathname === "/api/power") return Response.json({ state: "off", server: URL_ });
    throw new TypeError("Failed to fetch");
  });
  open();
  expect(await within(screen.getByRole("main")).findByRole("button", { name: "Turn on" })).toBeTruthy();
  expect(within(screen.getByRole("main")).getByText(/^The server is off\./)).toBeTruthy();
});
