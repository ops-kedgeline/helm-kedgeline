import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MockServer } from "../mock/api.ts";
import { App } from "../src/app.tsx";

configure({ asyncUtilTimeout: 5_000 }); // one second is too short on GitHub's machines

const URL_ = "https://helm.example";
let mock: MockServer;
let phone: boolean;
let turned: Set<() => void>;

function open(hash = "", token = "secret-token") {
  location.hash = hash;
  localStorage.setItem("helm.connection", JSON.stringify({ url: URL_, token }));
  return render(<App />);
}
const wheel = () => screen.getByRole("button", { name: "Menu" });
const cover = () => screen.getByRole("banner", { hidden: true });
const isOpen = () => wheel().getAttribute("aria-expanded") === "true" && !cover().hasAttribute("inert");
const lens = () => within(screen.getByRole("region", { name: "Glasses" }));
const shows = (text: string) => waitFor(() => expect(lens().getByRole("img").getAttribute("aria-label")).toContain(text), { timeout: 5_000 });
const link = (name: string) => within(cover()).getByRole("link", { name });

/** happy-dom follows a link to another part of the page later than a browser does. */
async function go(name: string) {
  fireEvent.click(link(name));
  await act(async () => {
    location.hash = link(name).getAttribute("href")!;
    dispatchEvent(new Event("hashchange"));
  });
}

beforeEach(() => {
  mock = new MockServer({ token: "secret-token", empty: true });
  vi.stubGlobal("fetch", mock.fetch);
  phone = true;
  turned = new Set();
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return phone;
    },
    addEventListener: (_: string, changed: () => void) => turned.add(changed),
    removeEventListener: (_: string, changed: () => void) => turned.delete(changed),
  }));
});
afterEach(() => {
  cleanup();
  expect(turned.size).toBe(0);
  vi.unstubAllGlobals();
  localStorage.clear();
  location.hash = "";
});

it("starts with the glasses and nothing else, and they are on", async () => {
  mock.features.remote = true;
  open();
  expect(await screen.findByRole("region", { name: "Glasses" })).toBeTruthy();
  const main = within(screen.getByRole("main"));
  expect(main.queryAllByRole("button")).toEqual([]);
  expect(main.queryAllByRole("link")).toEqual([]);
  expect(main.getByRole("heading").className).toBe("hidden");
  expect(document.title).toBe("Helm");
  expect(isOpen()).toBe(false);

  mock.add({ text: "Ship it?", options: ["Ship it", "Wait"], status: "queued" });
  await shows("> Ship it / Wait");
  mock.presses.push({ id: 1, move: "next" }); // from the watch
  await shows("Ship it / > Wait");
  expect(mock.requests.some((request) => request.includes("/v1/log"))).toBe(false); // nothing here shows it
});

it("opens the menu with the wheel, and closes it with the wheel, Escape or a choice", async () => {
  open();
  await screen.findByRole("region", { name: "Glasses" });
  fireEvent.click(wheel());
  expect(isOpen()).toBe(true);
  expect(screen.getByRole("main", { hidden: true }).hasAttribute("inert")).toBe(true);
  expect(within(cover()).getAllByRole("link").map((a) => a.textContent)).toEqual(["HelmThe Captain's Log", "Home", "Glasses", "Simulator", "Config", "Billing", "Log"]);
  expect(link("Home").getAttribute("aria-current")).toBe("page");
  fireEvent.click(wheel());
  expect(isOpen()).toBe(false);

  fireEvent.click(wheel());
  fireEvent.keyDown(wheel(), { key: "Escape" });
  expect(isOpen()).toBe(false);

  fireEvent.click(wheel());
  fireEvent.click(link("Home")); // already there, so the address does not change
  expect(isOpen()).toBe(false);

  fireEvent.click(wheel());
  await go("Config");
  expect(await screen.findByRole("heading", { name: "Config" })).toBeTruthy();
  expect(isOpen()).toBe(false);
  expect(screen.queryByRole("region", { name: "Glasses" })).toBeNull();
  await go("Home");
  expect(await screen.findByRole("region", { name: "Glasses" })).toBeTruthy();
});

it("becomes the ordinary page when there is room for it", async () => {
  open();
  await screen.findByRole("region", { name: "Glasses" });
  phone = false;
  act(() => turned.forEach((changed) => changed()));
  expect(await screen.findByRole("heading", { name: "Glasses" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Home" })).toBeNull();
  expect(cover().hasAttribute("inert")).toBe(false);
});

it("says at home when the server is lost", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
  open();
  expect(await within(await screen.findByRole("main")).findByText(/Trying again\.$/)).toBeTruthy();
});

it("says at home when the token is refused", async () => {
  open("", "old-token");
  expect(await within(screen.getByRole("main")).findByText("The server refused the token. Sign out, then sign in again.")).toBeTruthy();
});

it("can turn the server on from home", async () => {
  vi.stubGlobal("fetch", async (input: string | URL) => {
    if (new URL(String(input)).pathname === "/api/power") return Response.json({ state: "off", server: URL_ });
    throw new TypeError("Failed to fetch");
  });
  open();
  expect(await within(screen.getByRole("main")).findByRole("button", { name: "Turn on" })).toBeTruthy();
  expect(within(screen.getByRole("main")).getByText(/^The server is off\./)).toBeTruthy();
});
