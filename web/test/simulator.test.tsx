import { act, cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type RemotePress, wrap } from "../../shared/contract.ts";
import { MockServer } from "../mock/api.ts";
import { Api } from "../src/api.ts";
import { App } from "../src/app.tsx";
import { untilHalfHour } from "../src/practice.ts";
import { POLL_MS } from "../src/server-state.ts";

configure({ asyncUtilTimeout: 5_000 }); // one second is too short on GitHub's machines

let mock: MockServer;
/** In steps, because the page is drawn, and its timers are set, only at the end of each. */
const later = async (ms: number) => {
  for (let left = ms; left > 0; left -= 250) await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 250)));
};
const lens = () => within(screen.getByRole("region", { name: "Practice glasses" }));
const shows = () => lens().getByRole("img").getAttribute("aria-label")!;
/** The same without the info bar, and who sent it, when, and which of how many it is. */
const below = () => shows().replace(/\d\d:\d\d[^/]*\/ /, "").replace(/ \/ (test|simulator) \/ \d\d:\d\d( \/ \d\/\d)?/, "");
const tap = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await later(100);
};
const BAR_ONLY = /^Glasses show: \d\d:\d\d(, \d+ waiting)?( \/ wheel)?$/;
/** Types it and sends it. */
const request = async (text: string) => {
  say(text);
  await tap("Send");
};
const say = (text: string) => fireEvent.change(lens().getByRole("textbox"), { target: { value: text } });
/** Sends something that waits, or that the test buttons don't have. */
const arrive = async (card: Parameters<MockServer["add"]>[0]) => {
  mock.add(card);
  await later(100);
};
const toConfirm = { text: "Delete the old\nbackups?", options: ["Delete", "Keep"], confirm: true, status: "queued" } as const;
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
}

// The screen loads when it is first opened, which needs a clock that runs by itself.
beforeAll(async () => {
  vi.stubGlobal("fetch", new MockServer({ token: "secret-token", empty: true }).fetch);
  open();
  await screen.findByRole("button", { name: "Next" });
  cleanup();
});
beforeEach(() => {
  mock = new MockServer({ token: "secret-token", empty: true });
  vi.stubGlobal("fetch", mock.fetch);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  location.hash = "";
});

/** What the Card button sends, as the glasses show it: the whole text on one page. */
const STORM_TEXT = "Storm warning for tonight. The harbour master asks every crew to take the sails down before eight, double the mooring lines and tie up all loose rope on deck. High water is at 23:40.";
const STORM = wrap(STORM_TEXT).join(" / ");
const ASK = wrap("Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. Ship it?").join(" / ");

it("receives a question on the practice glasses and answers it", async () => {
  await wear();
  await tap("Question");
  await later(500);
  expect(below()).toBe(`Glasses show: ${ASK} / > Ship it / Wait / Ask later`);
  await tap("Next");
  expect(shows()).toContain("/ Ship it / > Wait / Ask later");
  await tap("Choose");
  expect(shows()).toMatch(BAR_ONLY);
  await later(9_000);
  expect(shows()).toMatch(BAR_ONLY);
  await later(1_000);
  expect(shows()).toBe("Glasses are dark"); // ten seconds after the last press
  expect(mock.cards[0]).toMatchObject({ source: "simulator", status: "answered", answer: 1, answered_via: "glasses" });
  expect(written()).toEqual(["arrived", "shown (drill)", "answered (drill)"]);
  expect(screen.getByText("You answered “Wait” to")).toBeTruthy(); // in the log on the same screen
});

it("asks once more when the question wants it", async () => {
  await wear();
  await arrive({ ...toConfirm, options: [...toConfirm.options] });
  await later(500);
  await tap("Choose");
  expect(below()).toBe("Glasses show: Delete the old / backups? / Send? / > Delete / choose = yes");
  expect(mock.cards[0].status).toBe("delivered");
  await tap("Back");
  expect(shows()).toContain("> Delete"); // back to the question
  await tap("Choose");
  await tap("Choose");
  expect(mock.cards[0]).toMatchObject({ status: "answered", answer: 0 });
});

it("goes dark by itself, and brings the question back on a press", async () => {
  await wear();
  await tap("Question");
  await later(8_500);
  expect(shows()).toBe("Glasses are dark");
  expect(mock.cards[0].status).toBe("held");
  await tap("Next");
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d, 1 waiting \/ wheel$/); // the bar first
  await tap("Next");
  expect(shows()).toContain("> Ship it");
  await tap("Back");
  expect(shows()).toMatch(/, 1 waiting \/ wheel$/); // out of the question
  await tap("Back");
  expect(shows()).toBe("Glasses are dark");
  expect(mock.cards[0].status).toBe("held");
  expect(written()).toEqual(["arrived", "shown (drill)", "timeout (drill)", "looked (drill)", "shown (drill)", "later (drill)"]);
});

it("goes through what is held, then shows the last card again, and says when there is nothing", async () => {
  await wear();
  await tap("Next");
  expect(shows()).toMatch(BAR_ONLY);
  expect(lens().getByText(/^Next to go through what is waiting/)).toBeTruthy();
  await tap("Next");
  expect(lens().getByText("Nothing is waiting.")).toBeTruthy();
  await tap("Back");
  await arrive({ text: "Build 42 passed. 0\nerrors" });
  mock.add({ text: "PR 12 merged", status: "held" });
  await later(500);
  await tap("Next");
  expect(shows()).toContain("2 waiting");
  expect(mock.cards.map((card) => card.status)).toEqual(["held", "held"]); // counted, not shown
  await tap("Next");
  expect(shows()).toMatch(/, 1 waiting \/ /);
  await tap("Next");
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d \/ /);
  expect(mock.cards.map((card) => card.status)).toEqual(["delivered", "delivered"]);
  const shown = shows();
  await tap("Next");
  expect(shows()).toMatch(BAR_ONLY); // past the last one
  await tap("Next");
  expect(shows()).toBe(shown.replace(" / 2/2", "")); // none of those that wait
  expect(lens().getByText(/the last card is shown again/)).toBeTruthy();
  await tap("Back");
  await tap("Card"); // comes while the bar is lit
  await later(500);
  expect(below()).toBe(`Glasses show: ${STORM}`);
  await later(8_500);
  expect(below()).toBe(`Glasses show: ${STORM}`); // there is a lot to read
  await later(1_500);
  expect(shows()).toBe("Glasses are dark");
});

it("holds to talk, about something new or to a card, and drops what is not meant", async () => {
  await wear();
  expect(lens().getByText("Type “helm” and then your message.")).toBeTruthy(); // the to-do list is off
  await request("Helm, what is next today?");
  expect(lens().getByText("Sent. An answer lights up by itself.")).toBeTruthy();
  await tap("Card");
  await later(500);
  await tap("Choose");
  expect(lens().getByLabelText(/^Your reply/)).toBeTruthy();
  say("Roll it back");
  await tap("Next");
  expect(mock.log.filter((entry) => entry.what === "said").map((entry) => [entry.note, entry.card?.text])).toEqual([["what is next today?", undefined], ["Roll it back", STORM.replaceAll(" / ", "\n")]]);
  await later(3_500);
  expect(shows()).toMatch(BAR_ONLY);
  await tap("Choose");
  await tap("Choose"); // Agents, the only one in the menu
  expect(shows()).toMatch(/\d \/ microphone \/ choose = send$/);
  expect(document.activeElement).toBe(lens().getByRole("textbox"));
  say("Oh, never mind");
  expect(shows()).toMatch(/\d \/ Oh, never mind \/ microphone \/ choose = send$/);
  await tap("Back");
  expect(shows()).toMatch(BAR_ONLY);
  expect(lens().getByRole("textbox")).toHaveProperty("value", "");
  await tap("Choose");
  await tap("Choose");
  await tap("Next");
  expect(lens().getByText("Nothing was said, so nothing was sent.")).toBeTruthy();
  expect(shows()).toMatch(BAR_ONLY);
  expect(mock.log.filter((entry) => entry.what === "said")).toHaveLength(2);
});

it("brings up the to-do list, goes round it, and speaks about an item", async () => {
  mock.features = { ...mock.features, todo: true };
  await wear();
  expect(lens().getByText(/^Type “helm” and then your message, or “todo” for your list\./)).toBeTruthy();
  await request("todo");
  expect(shows()).toMatch(/\d \/ Nothing to do \/ To-do list$/);
  expect(lens().getByText(/^Back to leave\. Choose/)).toBeTruthy();
  await tap("Choose");
  expect(lens().getByLabelText(/^Your reply/)).toBeTruthy();
  say("What was on it yesterday?");
  await tap("Next");
  await tap("Next"); // nothing to go on to yet
  expect(shows()).toMatch(BAR_ONLY);
  await later(3_000);
  mock.todos = ["Buy batteries", "Oil the wheel", ...Array.from({ length: 8 }, (_, i) => `Knot ${i}`), "Mend the sail"].map((text) => ({ id: text, text, created_at: "" }));
  await request("To-do!");
  expect(shows()).toMatch(/ \/ - Buy batteries \/ - Oil the wheel \/ .* \/ To-do list \/ 11 \/ p\. 1\/2$/);
  await tap("Next");
  expect(shows()).toMatch(/\d \/ - Knot 7 \/ - Mend the sail \/ To-do list \/ 11 \/ p\. 2\/2$/);
  await tap("Choose");
  expect(lens().getByLabelText(/^Your reply/)).toBeTruthy();
  await tap("Back");
  expect(shows()).toMatch(/2\/2$/);
  await tap("Next");
  expect(shows()).toMatch(/1\/2$/);
  await tap("Back");
  expect(shows()).toMatch(BAR_ONLY);
  expect(mock.log.filter((entry) => entry.drill).map((entry) => [entry.what, entry.note])).toEqual([["command", "todo"], ["said", "What was on it yesterday?"], ["command", "To-do!"]]);
});

it("shows the calendar after “today”", async () => {
  await wear();
  await request("Today");
  expect(shows()).toMatch(/ \/ The calendar is off$/);
  mock.features = { ...mock.features, calendar: true };
  mock.agenda = ["14:00 Dentist", "09:00 Standup"];
  await tap("Back");
  await later(POLL_MS);
  expect(lens().getByText(/^Type “helm” and then your message, or “today” for your calendar\./)).toBeTruthy();
  await request("today?");
  expect(shows()).toMatch(/ \/ 14:00 Dentist \/ Calendar \/ p\. 1\/2$/);
  await tap("Next");
  expect(shows()).toMatch(/ \/ 09:00 Standup \/ Calendar \/ p\. 2\/2$/);
  await tap("Back");
  expect(shows()).toMatch(BAR_ONLY);
});

it("has just Next, Choose and Back, whatever the real glasses are set to", async () => {
  mock.features = { ...mock.features, taps: true };
  mock.infoBar = { ...mock.infoBar, controls: { press: "back", hold: "next", double_press: "speak", tap: "speak", double_tap: "next", triple_tap: "back" } };
  await wear();
  const names = within(lens().getByRole("group", { name: "Controls" })).getAllByRole("button").map((button) => button.textContent);
  expect(names).toEqual(["Next", "Choose", "Back"]);
  await tap("Back"); // there is nothing to leave
  expect(shows()).toBe("Glasses are dark");
  await tap("Next");
  expect(shows()).toMatch(BAR_ONLY);
  await tap("Back");
  expect(shows()).toBe("Glasses are dark");
  await request("helm hello");
  expect(lens().getByText("Sent. An answer lights up by itself.")).toBeTruthy();
});

it("says why nothing happened, and hints only at what is on", async () => {
  await wear();
  await request("Good morning");
  expect(shows()).toMatch(/ \/ Say "helm" first$/);
  expect(lens().getByText("Next to go past it. Choose to try again.")).toBeTruthy();
  await tap("Next");
  expect(shows()).toMatch(BAR_ONLY);
  mock.features = { ...mock.features, agents: false, todo: true };
  await later(POLL_MS);
  expect(lens().getByText(/^Type “todo” for your list\./)).toBeTruthy();
  await request("helm, good morning");
  expect(shows()).toMatch(/ \/ Agents are off$/);
  await later(4_500);
  expect(shows()).toMatch(BAR_ONLY);
  await tap("Card");
  await later(500);
  expect(lens().getByText("Next to go past it.")).toBeTruthy();
  await later(10_000);
  mock.features = { ...mock.features, todo: false };
  await request("todo"); // the page doesn't know yet, but the server does
  expect(lens().getByRole("alert").textContent).toMatch(/Everything that listens is switched off/);
  await later(POLL_MS);
  expect(lens().getByText(/^Nobody listens\./)).toBeTruthy();
  expect(lens().getByRole("button", { name: "Send" })).toHaveProperty("disabled", true);
});

it("shows a quick answer, with the bar still up", async () => {
  mock.features = { ...mock.features, helper: true };
  await wear();
  await request("helm hello");
  expect(shows()).toMatch(BAR_ONLY);
  await later(10_000);
  expect(shows()).toBe("Glasses are dark"); // there is no key for Helm's own agent
  mock.helper.ready = true;
  await request("helm hello");
  await later(500);
  expect(shows()).toMatch(/\d \/ Aye, captain\. \/ Helm \/ \d\d:\d\d$/);
  await tap("Choose");
  say("Thanks");
  mock.failNext = { match: "/drill/events", status: 500 };
  await tap("Next");
  expect(lens().getByRole("alert").textContent).toBe("That did not reach the server. Made to fail.");
});

it("is always on, but receives nothing on a hidden page", async () => {
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await wear();
  await tap("Question");
  await later(20_000);
  expect(mock.cards[0].status).toBe("queued");
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await later(500);
  expect(mock.cards[0].status).toBe("delivered");
});

describe("the watch remote", () => {
  let last = 0;
  const watch = async (times = 1, move: RemotePress["move"] = "next", text?: string) => {
    for (let i = 0; i < times; i++) mock.presses.push({ id: ++last, move, text });
    for (let i = 0; i < 10; i++) await later(30); // the page is drawn in between
  };
  const asked = () => mock.requests.filter((request) => request === "GET /v1/drill/remote").length;
  beforeEach(() => {
    last = 0;
    mock.features = { ...mock.features, remote: true };
  });

  it("presses Next, in the dark and on what is lit", async () => {
    await wear();
    await watch();
    expect(shows()).toMatch(/^Glasses show: \d\d:\d\d/);
    await arrive({ text: "Ship it?", options: ["Yes", "No"], status: "queued" });
    await later(500);
    expect(below()).toBe("Glasses show: Ship it? / > Yes / No"); // it came while the bar was lit
    await watch();
    expect(below()).toBe("Glasses show: Ship it? / Yes / > No");
  });

  it("takes quick presses one after the other", async () => {
    await wear();
    await arrive({ text: "Ship it?", options: ["Yes", "No", "Later"], status: "queued" });
    await later(500);
    await watch(2);
    expect(below()).toBe("Glasses show: Ship it? / Yes / No / > Later");
  });

  it("goes back, and chooses only on a question", async () => {
    await wear();
    await arrive({ text: "Ship it?", options: ["Yes", "No"], status: "queued" });
    await later(500);
    await watch(1, "choose");
    expect(mock.cards[0]).toMatchObject({ status: "answered", answer: 0 });
    expect(mock.log.at(-1)).toMatchObject({ what: "answered", note: "Yes" });
    await watch(1, "choose");
    expect(shows()).toMatch(/\d \/ wheel \/ > Agents$/);
    await watch(1, "back");
    expect(shows()).toMatch(BAR_ONLY);
    await arrive({ text: "Aye", status: "queued" });
    await later(500);
    await watch(1, "choose");
    expect(lens().getByRole("status").textContent).toBe("There is nothing to choose.");
    await watch(1, "back");
    await watch(1, "back");
    expect(shows()).toBe("Glasses are dark");
  });

  it("goes round the answers, and on to the next card with the last of them", async () => {
    await wear();
    mock.add({ text: "PR 12 merged", status: "held" });
    await arrive({ text: "Ship it?", options: ["Yes", "No"], status: "queued" });
    await later(500);
    expect(below()).toBe("Glasses show: Ship it? / > Yes / No / Next card");
    await watch(3);
    expect(below()).toBe("Glasses show: Ship it? / > Yes / No / Next card"); // round
    await watch(2);
    expect(below()).toBe("Glasses show: Ship it? / Yes / No / > Next card");
    expect(lens().getByText(/^Choose to put the question off and see the next card/)).toBeTruthy();
    await watch(1, "choose");
    expect(below()).toBe("Glasses show: PR 12 merged");
    expect(mock.cards.find((card) => card.text === "Ship it?")).toMatchObject({ status: "held", answer: null });
    await watch(2); // the bar, and the round again
    expect(below()).toBe("Glasses show: Ship it? / > Yes / No");
  });

  it("speaks about the card that was lit, also when that has just gone dark", async () => {
    await wear();
    for (const late of [false, true]) {
      await arrive({ text: "Aye", status: "queued" });
      await later(500);
      if (late) await later(4_000);
      expect(below() === "Glasses show: Aye").toBe(!late);
      await watch(1, "listen");
      expect(lens().getByRole("textbox")).toBeTruthy();
      await later(8_000); // longer than the card would have stayed
      await watch(1, "speak", "Who says so?");
      expect(mock.log.at(-1)).toMatchObject({ what: "said", note: "Who says so?", card: { text: "Aye" } });
      await later(10_000);
      expect(shows()).toBe("Glasses are dark");
    }
  });

  it("answers a question by name, and keeps it lit meanwhile", async () => {
    await wear();
    await arrive({ text: "Ship it?", options: ["Yes", "No"], status: "queued" });
    await later(500);
    await watch(1, "listen");
    await later(15_000);
    await watch(1, "speak", "maybe");
    expect(lens().getByRole("status").textContent).toBe("“maybe” is not one of the answers.");
    await watch(1, "speak", "No.");
    expect(mock.cards[0]).toMatchObject({ status: "answered", answer: 1 });
  });

  it("ignores a press for a card that has just gone dark, and takes the next one", async () => {
    await wear();
    await arrive({ text: "Aye", status: "queued" });
    await later(500);
    expect(below()).toBe("Glasses show: Aye");
    await later(4_000);
    expect(shows()).toBe("Glasses are dark");
    await watch();
    expect(shows()).toBe("Glasses are dark");
    expect(lens().getByRole("status").textContent).toBe("The watch's press came just after the glasses went dark, so it did nothing.");
    await later(2_500);
    await watch();
    expect(shows()).toMatch(/^Glasses show: \d\d:\d\d/);
  });

  it("is not asked for while it is switched off", async () => {
    mock.features = { ...mock.features, remote: false };
    await wear();
    await later(11_000);
    expect(asked()).toBe(0);
    mock.features = { ...mock.features, remote: true };
    await later(POLL_MS + 500);
    expect(asked()).toBeGreaterThan(0);
  });

  it("says when it cannot be heard, and goes on by itself", async () => {
    await wear();
    mock.failNext = { match: "/drill/remote", status: 500 };
    await later(11_000);
    expect(lens().getByRole("alert").textContent).toBe("The remote is not heard. Made to fail. Trying again.");
    await later(5_500);
    await watch();
    expect(shows()).toMatch(/^Glasses show: \d\d:\d\d/);
    expect(lens().queryByRole("alert")).toBeNull();
  });
});

it("says when the server cannot be reached, and goes on by itself", async () => {
  await wear();
  mock.failNext = { match: "/drill/next", status: 0 };
  await later(11_000);
  expect(lens().getByRole("alert").textContent).toBe("The server did not answer. Trying again.");
  await later(6_000);
  await tap("Question");
  await later(500);
  expect(lens().queryByRole("alert")).toBeNull();
  mock.failNext = { match: "/drill/events", status: 500 };
  await tap("Choose");
  expect(lens().getByRole("alert").textContent).toBe("That did not reach the server. Made to fail.");
});

it("lights the info bar by itself at every full and half hour, unless that is off", async () => {
  await wear();
  const almost = () => vi.setSystemTime(Date.now() + untilHalfHour(new Date()) - 3_000); // not every second up to it
  almost();
  await tap("Next"); // the wait is worked out anew when they go dark
  await tap("Back");
  await later(2_000);
  expect(shows()).toBe("Glasses are dark");
  await later(1_500);
  expect(shows()).toMatch(/^Glasses show: \d\d:[03]0$/);
  await later(5_000);
  expect(shows()).toBe("Glasses are dark");
  mock.infoBar = { ...mock.infoBar, chime: false };
  almost();
  await tap("Next");
  await tap("Back");
  await later(4_000);
  expect(shows()).toBe("Glasses are dark");
  await tap("Card"); // takes over
  await later(500);
  expect(below()).toBe(`Glasses show: ${STORM}`);
});

it("says when the info bar could not be shown", async () => {
  await wear();
  vi.setSystemTime(Date.now() + untilHalfHour(new Date()) - 2_000);
  await tap("Next");
  await tap("Back");
  mock.failNext = { match: "/drill/info-bar", status: 500 };
  await later(3_000);
  expect(lens().getByText(/^The info bar could not be shown\./)).toBeTruthy();
  expect(shows()).toBe("Glasses are dark");
});

it("says when a test was not sent", async () => {
  await wear();
  mock.failNext = { match: "POST /v1/cards", status: 500 };
  await tap("Card");
  expect(screen.getByRole("alert").textContent).toBe("Not sent. Made to fail.");
  await tap("Card");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(mock.cards).toHaveLength(1);
});

it("reads a long question to its end before answering it", async () => {
  await wear();
  await arrive({ text: [..."abcdefghijk"].join("\n"), options: ["Yes", "No"], status: "queued" });
  await later(500);
  expect(below()).toBe("Glasses show: a / b / c / d / e / f / g / h / i / p. 1/2");
  expect(lens().getByText("Next for the rest of the question. Back to put it off.")).toBeTruthy();
  await tap("Next");
  expect(below()).toBe("Glasses show: j / k / > Yes / No");
  expect(mock.cards[0].status).toBe("delivered");
  await tap("Choose");
  expect(mock.cards[0]).toMatchObject({ status: "answered", answer: 0 });
});

it("turns the pages of a long card before it goes past it", async () => {
  await wear();
  await arrive({ text: [..."abcdefghijk"].join("\n"), options: [], status: "queued" });
  await later(500);
  expect(below()).toBe("Glasses show: a / b / c / d / e / f / g / h / i / p. 1/2");
  expect(lens().getByText("Next to turn the page. Back to leave. Choose to reply.")).toBeTruthy();
  await tap("Next");
  expect(below()).toBe("Glasses show: j / k / p. 2/2");
  await tap("Next");
  expect(shows()).toMatch(BAR_ONLY);
});

it("shows what an answer brings up, also a note, which has no id to report", async () => {
  await wear();
  await tap("Question");
  await later(500);
  const real = Api.prototype.drillEvent;
  const sent: string[] = [];
  vi.spyOn(Api.prototype, "drillEvent").mockImplementation(async function (this: Api, event) {
    sent.push(event.type);
    const reply = await real.call(this, event);
    return event.type === "answer" ? { ...reply, card: { id: null, pages: ["Shipped"], side: [], options: [], confirm: false, loops: false } } : reply;
  });
  await tap("Choose");
  await later(200);
  expect(below()).toBe("Glasses show: Shipped");
  expect(sent).toEqual(["answer"]);
});

it("opens the menu at the wheel, and shows what is chosen there", async () => {
  mock.features = { ...mock.features, todo: true, search: true };
  mock.todos = [{ id: "a", text: "Oil the wheel", created_at: "" }];
  await wear();
  await tap("Choose");
  expect(shows()).toMatch(/^Glasses show: \d\d:\d\d \/ wheel$/);
  expect(lens().getByText("Next to go through what is waiting. Choose for the menu.")).toBeTruthy();
  await tap("Choose");
  expect(shows()).toMatch(/\d \/ wheel \/ > Web search \/ To-do list \/ Agents$/);
  await tap("Next");
  await tap("Choose");
  expect(shows()).toMatch(/\d \/ - Oil the wheel \/ To-do list/);
  await tap("Back");
  expect(shows()).toMatch(BAR_ONLY);
  mock.failNext = { match: "/drill/events", status: 500 };
  await tap("Choose");
  await tap("Next");
  await tap("Choose");
  expect(lens().getByRole("alert").textContent).toBe("That did not reach the server. Made to fail.");
});

it("searches the web for what is typed, and asks on with a reply", async () => {
  mock.features = { ...mock.features, search: true };
  await wear();
  expect(lens().getByText("Type any question for the web, or “helm” and then your message.")).toBeTruthy();
  mock.failNext = { match: "/drill/events", status: 500 };
  await request("When is high water?");
  expect(lens().getByRole("textbox")).toHaveProperty("value", "When is high water?"); // to send it again
  await later(10_000);
  await tap("Send");
  expect(lens().getByRole("textbox")).toHaveProperty("value", "");
  await later(500);
  expect(shows()).toMatch(/\d \/ What the web says about: [^]*water\? \/ Web search/);
  expect(lens().getByLabelText(/^Your reply/)).toBeTruthy();
  await request("And tomorrow?");
  await later(500);
  expect(shows()).toContain("And tomorrow?");
  await tap("Back");
  await tap("Choose");
  await tap("Choose"); // Web search
  expect(lens().getByText("Type your question or message.")).toBeTruthy();
  say("todo");
  await tap("Choose");
  expect(mock.log.filter(({ what }) => what === "searched" || what === "said").map(({ what, note }) => [what, note])).toEqual([["searched", "When is high water?"], ["said", "And tomorrow?"], ["searched", "todo"]]);
  expect(screen.getAllByText("You asked the web").length).toBeGreaterThan(0);
});
