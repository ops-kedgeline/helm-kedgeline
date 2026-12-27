import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { MockServer } from "../mock/api.ts";
import { App } from "../src/app.tsx";
import * as pictures from "../src/photo.ts";
import { untilHalfHour } from "../src/practice.ts";
import { POLL_MS } from "../src/server-state.ts";

let mock: MockServer;
let user: ReturnType<typeof userEvent.setup>;
const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const lens = () => within(screen.getByRole("region", { name: "Practice glasses" }));
const shows = () => lens().getByRole("img").getAttribute("aria-label");
const tap = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await later(100);
};
const say = (text: string) => fireEvent.change(lens().getByRole("textbox"), { target: { value: text } });
/** Fills the form with an example and sends it. */
const sendExample = async (name: string) => {
  await tap(name);
  await tap("Send");
};
const written = () => mock.log.map((entry) => entry.what + (entry.drill ? " (drill)" : ""));

function open() {
  location.hash = "#/simulator";
  localStorage.setItem("helm.connection", JSON.stringify({ url: "https://helm.example", token: "secret-token" }));
  return render(<App />);
}
/** Opens the screen with timers that the test moves on. */
async function wear() {
  vi.useFakeTimers();
  open();
  await later(100);
  await tap("Put on");
}

// The screen loads when it is first opened, which needs a clock that runs by itself.
beforeAll(async () => {
  vi.stubGlobal("fetch", new MockServer({ token: "secret-token", empty: true }).fetch);
  open();
  await screen.findByRole("button", { name: "Put on" });
  cleanup();
});
beforeEach(() => {
  mock = new MockServer({ token: "secret-token", empty: true });
  vi.stubGlobal("fetch", mock.fetch);
  user = userEvent.setup();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  location.hash = "";
});

it("receives a question on the practice glasses and answers it with the button", async () => {
  await wear();
  await sendExample("Question");
  await later(500);
  expect(shows()).toBe("Glasses show: Build 42 passed. / Ship it? / > Ship it");
  await tap("Press");
  expect(shows()).toContain("> Wait");
  await tap("Hold");
  expect(shows()).toBe("Glasses are dark");
  expect(mock.cards[0]).toMatchObject({ source: "simulator", status: "answered", answer: 1, answered_via: "glasses" });
  expect(written()).toEqual(["arrived", "shown (drill)", "answered (drill)"]);
  expect(screen.getByText("You answered “Wait” to")).toBeTruthy(); // in the log on the same screen
});

it("asks to hold again when the question wants it", async () => {
  await wear();
  await sendExample("Question to confirm");
  await later(500);
  await tap("Hold");
  expect(shows()).toBe("Glasses show: Send? / Delete / hold = yes");
  expect(mock.cards[0].status).toBe("delivered");
  await tap("Press twice");
  expect(shows()).toContain("> Delete"); // back to the question
  await tap("Hold");
  await tap("Hold");
  expect(mock.cards[0]).toMatchObject({ status: "answered", answer: 0 });
});

it("goes dark by itself, and brings the question back on a press", async () => {
  await wear();
  await sendExample("Question");
  await later(8_500);
  expect(shows()).toBe("Glasses are dark");
  expect(mock.cards[0].status).toBe("held");
  await tap("Press");
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d, 1 waiting$/); // the bar first
  await tap("Press");
  expect(shows()).toContain("> Ship it");
  await tap("Press twice");
  expect(mock.cards[0].status).toBe("held");
  expect(written()).toEqual(["arrived", "shown (drill)", "timeout (drill)", "looked (drill)", "shown (drill)", "later (drill)"]);
});

it("goes through what is held, then shows the last card again, and says when there is nothing", async () => {
  await wear();
  await tap("Press");
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d$/);
  expect(lens().getByText(/^Press again to go through what is waiting/)).toBeTruthy();
  await tap("Press");
  expect(lens().getByText("Nothing is waiting.")).toBeTruthy();
  await sendExample("Card");
  expect(screen.getByText("Held until you next press the button on the glasses.")).toBeTruthy();
  mock.add({ text: "PR 12 merged", status: "held" });
  await later(500);
  expect(shows()).toBe("Glasses are dark");
  await tap("Press");
  expect(shows()).toContain("2 waiting");
  expect(mock.cards.map((card) => card.status)).toEqual(["held", "held"]); // counted, not shown
  await tap("Press");
  expect(shows()).toMatch(/, 1 waiting \/ /);
  await tap("Press");
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d \/ /);
  expect(mock.cards.map((card) => card.status)).toEqual(["delivered", "delivered"]);
  const shown = shows();
  await tap("Press");
  expect(shows()).toBe("Glasses are dark"); // past the last one
  await tap("Press");
  await tap("Press");
  expect(shows()).toBe(shown);
  expect(lens().getByText(/the last card is shown again/)).toBeTruthy();
  await sendExample("Urgent card"); // waits until the glasses are dark again
  await later(4_500);
  expect(shows()).toBe("Glasses show: Site is down since / 9:40"); // no bar: you did not press for it
});

it("holds to talk, about something new or to a card, and drops what is not meant", async () => {
  await wear();
  await tap("Hold");
  expect(shows()).toMatch(/\d \/ microphone \/ press = send$/);
  expect(lens().getByText(/^Type “helm” and then your message\. The/)).toBeTruthy(); // the to-do list is off
  say("Helm, what is next today?");
  await tap("Press");
  expect(lens().getByText("Sent to your agents.")).toBeTruthy();
  await sendExample("Urgent card");
  await later(500);
  await tap("Hold");
  expect(lens().getByLabelText(/^Your reply to “Site is down since 9:40”/)).toBeTruthy();
  say("Roll it back");
  await tap("Press");
  expect(mock.log.filter((entry) => entry.what === "said").map((entry) => [entry.note, entry.card?.text])).toEqual([["what is next today?", undefined], ["Roll it back", "Site is down since\n9:40"]]);
  await later(3_500);
  await tap("Hold");
  say("Oh, never mind");
  await tap("Press twice");
  expect(shows()).toBe("Glasses are dark");
  await tap("Hold");
  await tap("Press");
  expect(lens().getByText("Nothing was said, so nothing was sent.")).toBeTruthy();
  expect(mock.log.filter((entry) => entry.what === "said")).toHaveLength(2);
});

it("brings up the to-do list, goes round it, and speaks about an item", async () => {
  mock.features = { ...mock.features, todo: true };
  await wear();
  await tap("Hold");
  expect(lens().getByText(/^Type “helm” and then your message, or “todo” for your list\./)).toBeTruthy();
  say("todo");
  await tap("Press");
  expect(shows()).toMatch(/\d \/ Nothing to do$/);
  expect(lens().getByText(/^Press twice to leave\. Hold/)).toBeTruthy();
  await tap("Hold");
  expect(lens().getByLabelText(/^About your list/)).toBeTruthy();
  say("What was on it yesterday?");
  await tap("Press");
  await tap("Press"); // nothing to go on to yet
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d$/);
  await later(3_000);
  mock.todos = ["Buy batteries", "Oil the wheel", ...Array.from({ length: 6 }, (_, i) => `Knot ${i}`), "Mend the sail"].map((text) => ({ id: text, text, created_at: "" }));
  await tap("Hold");
  say("To-do!");
  await tap("Press");
  expect(shows()).toMatch(/ \/ - Buy batteries \/ - Oil the wheel \/ .* \/ 1\/2$/);
  await tap("Press");
  expect(shows()).toMatch(/\d \/ - Knot 5 \/ - Mend the sail \/ 2\/2$/);
  await tap("Hold");
  expect(lens().getByLabelText(/^About your list/)).toBeTruthy();
  await tap("Press twice");
  expect(shows()).toMatch(/2\/2$/);
  await tap("Press");
  expect(shows()).toMatch(/1\/2$/);
  await tap("Press twice");
  expect(shows()).toBe("Glasses are dark");
  expect(mock.log.filter((entry) => entry.drill).map((entry) => [entry.what, entry.note])).toEqual([["command", "todo"], ["said", "What was on it yesterday?"], ["command", "To-do!"]]);
});

it("taps the frame, and presses the button as it was set up", async () => {
  mock.features = { ...mock.features, taps: true };
  mock.watch = { ...mock.watch, controls: { press: "back", hold: "next", double_press: "speak", tap: "speak", double_tap: "next", triple_tap: "back" } };
  await wear();
  expect(lens().getByText("Dark, and waiting. Press for the time. Press twice to speak.")).toBeTruthy();
  await tap("Tap three times"); // only goes back, and there is nothing to leave
  expect(shows()).toBe("Glasses are dark");
  await tap("Tap twice");
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d$/);
  await tap("Tap three times");
  expect(shows()).toBe("Glasses are dark");
  await sendExample("Question to confirm");
  await later(500);
  const question = shows();
  expect(lens().getByText("Hold for the next answer, and then past the question. Press twice to answer.")).toBeTruthy();
  await tap("Tap"); // speaks elsewhere, but never answers
  expect(shows()).toBe(question);
  await tap("Press twice");
  expect(shows()).toMatch(/^Glasses show: Send\? .* double press = yes$/);
  await tap("Tap");
  expect(mock.cards[0].status).toBe("delivered");
  await tap("Press twice");
  expect(mock.cards[0].status).toBe("answered");
  await tap("Tap");
  expect(shows()).toMatch(/microphone \/ hold = send$/);
  expect(lens().getByText("Listening. Hold to send it, or press to go back.")).toBeTruthy();
  await tap("Press");
  expect(shows()).toBe("Glasses are dark");
});

it("has no taps while they are switched off", async () => {
  await wear();
  expect(screen.queryByRole("group", { name: "Taps on the frame" })).toBeNull();
});

it("says why nothing happened, and hints only at what is on", async () => {
  await wear();
  await tap("Hold");
  say("Good morning");
  await tap("Press");
  expect(shows()).toMatch(/ \/ Say "helm" first, or \/ "todo"$/);
  expect(lens().getByText("Press to go past it. Hold to speak again.")).toBeTruthy();
  await tap("Press");
  expect(shows()).toBe("Glasses are dark");
  mock.features = { ...mock.features, agents: false, todo: true };
  await later(POLL_MS);
  await tap("Hold");
  expect(lens().getByText(/^Type “todo” for your list\./)).toBeTruthy();
  say("helm, good morning");
  await tap("Press");
  expect(shows()).toMatch(/ \/ Agents are off$/);
  await later(8_500);
  await sendExample("Urgent card");
  await later(500);
  expect(lens().getByText("Press to go past it.")).toBeTruthy();
  await later(4_000);
  mock.features = { ...mock.features, todo: false };
  await tap("Hold"); // the page doesn't know yet, but the reply says so
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d$/);
  await later(POLL_MS);
  expect(lens().getByText("Dark, and waiting. Press for the time.")).toBeTruthy();
});

it("shows a quick answer, with the bar still up, and goes dark without one", async () => {
  mock.features = { ...mock.features, helper: true };
  await wear();
  await tap("Hold");
  say("helm hello");
  await tap("Press");
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d$/);
  await later(3_000);
  expect(shows()).toBe("Glasses are dark"); // there is no key for Helm's own agent
  mock.helper.ready = true;
  await tap("Hold");
  say("helm hello");
  await tap("Press");
  await later(500);
  expect(shows()).toMatch(/\d \/ Aye, captain\.$/);
  await tap("Hold");
  say("Thanks");
  mock.failNext = { match: "/drill/events", status: 500 };
  await tap("Press");
  expect(lens().getByRole("alert").textContent).toBe("That did not reach the server. Made to fail.");
});

it("keeps the to-do list next to the glasses, only while it is on", async () => {
  open();
  await screen.findByRole("button", { name: "Put on" });
  expect(screen.queryByRole("heading", { name: "To-do list" })).toBeNull();
  cleanup();
  mock.features = { ...mock.features, todo: true };
  mock.failNext = { match: "GET /v1/todos", status: 500 };
  open();
  expect((await screen.findByRole("alert")).textContent).toBe("The list could not be loaded. Made to fail.");
  cleanup();
  open();
  const list = within(await screen.findByRole("region", { name: "To-do list" }));
  expect(await list.findByText("Nothing to do.")).toBeTruthy();
  const add = list.getByRole("button", { name: "Add" });
  expect(add).toHaveProperty("disabled", true);
  await user.type(list.getByLabelText("New item"), "Oil the wheel");
  mock.failNext = { match: "POST /v1/todos", status: 422 };
  await user.click(add);
  expect((await list.findByRole("alert")).textContent).toBe("Not changed. Made to fail.");
  expect(list.getByLabelText("New item")).toHaveProperty("value", "Oil the wheel"); // to try again
  await user.click(add);
  await user.click(await list.findByRole("button", { name: "Done: Oil the wheel" }));
  expect(await list.findByText("Nothing to do.")).toBeTruthy();
  expect(document.activeElement).toBe(list.getByRole("heading"));
  expect(mock.log.map((entry) => entry.note)).toEqual(["added: Oil the wheel", "done: Oil the wheel"]);
  expect(await screen.findByText("Done, and off the to-do list")).toBeTruthy();
});

it("shows what an agent changed on the to-do list", async () => {
  vi.useFakeTimers();
  mock.features = { ...mock.features, todo: true };
  open();
  await later(100);
  mock.todos = [{ id: "t", text: "Buy rope", created_at: "" }];
  mock.write("todo", { note: "added: Buy rope" });
  await later(POLL_MS + 100);
  expect(screen.getByRole("button", { name: "Done: Buy rope" })).toBeTruthy();
});

it("receives nothing while off or on a hidden page", async () => {
  await wear();
  await tap("Take off");
  await sendExample("Question");
  await later(20_000);
  expect(mock.cards[0].status).toBe("queued");
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await tap("Put on");
  await later(20_000);
  expect(mock.cards[0].status).toBe("queued");
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await later(500);
  expect(mock.cards[0].status).toBe("delivered");
});

it("says when the server cannot be reached, and goes on by itself", async () => {
  await wear();
  mock.failNext = { match: "/drill/next", status: 0 };
  await later(11_000);
  expect(lens().getByRole("alert").textContent).toBe("The server did not answer. Trying again.");
  await later(6_000);
  await sendExample("Question");
  await later(500);
  expect(lens().queryByRole("alert")).toBeNull();
  mock.failNext = { match: "/drill/events", status: 500 };
  await tap("Hold");
  expect(lens().getByRole("alert").textContent).toBe("That did not reach the server. Made to fail.");
});

it("reports a battery level, and says what failed", async () => {
  await wear();
  await tap("Battery at 15%");
  expect(lens().getByText("The battery is at 15%.")).toBeTruthy();
  expect(mock.device.battery).toBe(15);
  mock.failNext = { match: "/drill/events", status: 500 };
  await tap("Battery at 90%");
  expect(lens().getByRole("alert").textContent).toBe("That did not reach the server. Made to fail.");
  expect(mock.device.battery).toBe(15);
});

it("sends a request to a webhook, but not when it isn't JSON", async () => {
  mock.hooks = ["github", "uptime"].map((name) => ({ id: name, name, template: null, created_at: new Date().toISOString(), last_used_at: null }));
  open();
  await user.selectOptions(await screen.findByLabelText("Webhook"), "uptime");
  const body = screen.getByLabelText("Request (JSON)");
  fireEvent.change(body, { target: { value: "{oops" } });
  await user.click(screen.getByRole("button", { name: "Send request" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Not sent. The request is not valid JSON.");
  fireEvent.change(body, { target: { value: '{"title": "Site is up"}' } });
  await user.click(screen.getByRole("button", { name: "Send request" }));
  expect(await screen.findByText(/^Held until/)).toBeTruthy();
  expect(mock.cards[0]).toMatchObject({ source: "uptime", text: "Site is up" });
  expect(written()).toEqual(["arrived (drill)"]);
});

it("says when there are no webhooks, or when they did not load", async () => {
  open();
  expect(await screen.findByText(/You have no webhooks yet/)).toBeTruthy();
  cleanup();
  mock.failNext = { match: "/v1/hooks", status: 500 };
  open();
  expect((await screen.findByRole("alert")).textContent).toBe("The webhooks could not be loaded. Made to fail.");
});

it("sends a photo with a note, shows it here and in the log, and deletes it", async () => {
  const shrink = vi.spyOn(pictures, "shrink").mockRejectedValueOnce(new Error("This browser cannot read that file as a picture.")).mockResolvedValue("/9j/AA==");
  const paint = vi.spyOn(pictures, "paint").mockResolvedValue();
  open();
  const send = await screen.findByRole("button", { name: "Send photo" });
  expect(send).toHaveProperty("disabled", true);
  const file = new File(["x"], "plant.png", { type: "image/png" });
  await user.upload(screen.getByLabelText("Picture"), file);
  await user.type(screen.getByLabelText("Note (optional)"), "What is this?");
  await user.click(send);
  expect((await screen.findByRole("alert")).textContent).toContain("cannot read that file");
  await user.click(send);
  expect(await screen.findByRole("img", { name: "Photo: What is this?" })).toBeTruthy();
  expect(shrink).toHaveBeenLastCalledWith(file);
  await waitFor(() => expect(paint.mock.lastCall?.[1]).toBe("/9j/AA==")); // drawn a moment after its frame appears
  expect(mock.photos[0]).toMatchObject({ image: "/9j/AA==", note: "What is this?" });
  expect((screen.getByLabelText("Note (optional)") as HTMLInputElement).value).toBe("");

  location.hash = "#/log";
  await screen.findByRole("heading", { name: "Captain's log" });
  const details = (await screen.findByText("See the photo")).closest("details")!;
  expect(screen.queryByRole("img")).toBeNull(); // not fetched before you look
  details.open = true;
  fireEvent(details, new Event("toggle"));
  await screen.findByRole("img", { name: "Photo: What is this?" });
  mock.failNext = { match: "DELETE", status: 500 };
  await user.click(screen.getByRole("button", { name: "Delete photo" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Not deleted. Made to fail.");
  await user.click(screen.getByRole("button", { name: "Delete photo" }));
  await waitFor(() => expect(screen.queryByText("See the photo")).toBeNull());
  expect(mock.photos).toEqual([]);
  expect(screen.getByText("What is this?")).toBeTruthy(); // the line stays
});

it("says when a photo cannot be loaded or drawn, and forgets a deleted one", async () => {
  vi.spyOn(pictures, "shrink").mockResolvedValue("/9j/AA==");
  vi.spyOn(pictures, "paint").mockRejectedValueOnce(new Error("broken")).mockResolvedValue();
  open();
  const send = async () => {
    await user.upload(await screen.findByLabelText("Picture"), new File(["x"], "a.png", { type: "image/png" }));
    await user.click(screen.getByRole("button", { name: "Send photo" }));
  };
  await send();
  expect((await screen.findByRole("alert")).textContent).toBe("The photo could not be drawn.");
  await user.click(screen.getByRole("button", { name: "Delete photo" }));
  await waitFor(() => expect(screen.queryByRole("img", { name: "Photo without a note" })).toBeNull());
  mock.failNext = { match: "GET /v1/photos", status: 500 };
  await send();
  expect((await screen.findByRole("alert")).textContent).toBe("The photo could not be loaded. Made to fail.");
});

it("lights the time by itself at every full and half hour, unless that is off", async () => {
  await wear();
  const almost = () => vi.setSystemTime(Date.now() + untilHalfHour(new Date()) - 3_000); // not every second up to it
  almost();
  await tap("Press"); // the wait is worked out anew when they go dark
  await tap("Press twice");
  await later(2_000);
  expect(shows()).toBe("Glasses are dark");
  await later(1_500);
  expect(shows()).toMatch(/^Glasses show: \d\d:[03]0$/);
  await later(10_000);
  expect(shows()).toBe("Glasses are dark");
  mock.watch = { ...mock.watch, chime: false };
  almost();
  await tap("Press");
  await tap("Press twice");
  await later(4_000);
  expect(shows()).toBe("Glasses are dark");
  await tap("Half-hour clock"); // to try it, it need not be on
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d$/);
  await sendExample("Urgent card"); // takes over
  await later(500);
  expect(shows()).toBe("Glasses show: Site is down since / 9:40");
});

it("says when the time could not be shown", async () => {
  await wear();
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
  await tap("Half-hour clock");
  expect(lens().getByText(/^The time could not be shown\./)).toBeTruthy();
  expect(shows()).toBe("Glasses are dark");
});
