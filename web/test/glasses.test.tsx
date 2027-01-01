import { act, cleanup, configure, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type RemotePress, wrap } from "../../shared/contract.ts";
import { MockServer } from "../mock/api.ts";
import { Api } from "../src/api.ts";
import { App } from "../src/app.tsx";
import { untilHalfHour } from "../src/rules.ts";

configure({ asyncUtilTimeout: 5_000 }); // one second is too short on GitHub's machines

let mock: MockServer;
/** In steps, because the page is drawn, and its timers are set, only at the end of each. */
const later = async (ms: number) => {
  for (let left = ms; left > 0; left -= 250) await act(() => vi.advanceTimersByTimeAsync(Math.min(left, 250)));
};
const lens = () => within(screen.getByRole("region", { name: "Glasses" }));
const shows = () => lens().getByRole("img").getAttribute("aria-label")!;
/** The same without the info bar, and when it came. */
const below = () => shows().replace(/\d+:\d\d[^/]*\/ /, "").replace(/ \/ \d+:\d\d/, "");
const tap = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await later(100);
};
/** Nothing is lit but the time and what Next brings. */
const BAR_ONLY = /^Glasses show: \d+:\d\d(, next [^,/]+(, \d+ more)?)?$/;
/** Opens this in the menu. */
const pick = async (name: string) => {
  for (let i = 0; i < 9 && !shows().includes("/ > "); i++) await tap("Choose");
  for (let i = 0; i < 9 && !shows().includes(`> ${name}`); i++) await tap("Next");
  await tap("Choose");
};
/** Says it to this one in the menu. */
const ask = async (name: string, text: string) => {
  await pick(name);
  say(text);
  await tap("Choose");
};
const field = () => lens().getByRole<HTMLInputElement>("textbox", { name: "Say something" });
const say = (text: string) => fireEvent.change(field(), { target: { value: text } });
/** As from an agent. */
const arrive = async (card: Parameters<MockServer["add"]>[0]) => {
  mock.add(card);
  await later(100);
};
const toConfirm = { text: "Delete the old\nbackups?", options: ["Delete", "Keep"], confirm: true, status: "queued" } as const;
const written = () => mock.log.map((entry) => entry.what);

function open() {
  location.hash = "";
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
  vi.stubGlobal("fetch", new MockServer("secret-token").fetch);
  open();
  await screen.findByRole("button", { name: "Next" });
  cleanup();
});
beforeEach(() => {
  mock = new MockServer("secret-token");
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

const STORM_TEXT = "Storm warning for tonight. The harbour master asks every crew to take the sails down before eight, double the mooring lines and tie up all loose rope on deck. High water is at 23:40.";
const STORM = wrap(STORM_TEXT).join(" / ");
const ASK = wrap("Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. Ship it?").join(" / ");
const storm = () => arrive({ text: STORM.replaceAll(" / ", "\n"), status: "queued" });
const shipIt = () => arrive({ text: ASK.replaceAll(" / ", "\n"), options: ["Ship it", "Wait", "Ask later"], status: "queued" });

it("receives a question on the glasses and answers it", async () => {
  await wear();
  await shipIt();
  await later(500);
  expect(below()).toBe(`Glasses show: ${ASK} / > Ship it / Wait / Ask later`);
  await tap("Next");
  expect(shows()).toContain("/ Ship it / > Wait / Ask later");
  await tap("Choose");
  expect(shows()).toMatch(BAR_ONLY);
  await later(19_000);
  expect(shows()).toMatch(BAR_ONLY);
  await later(1_000);
  expect(shows()).toBe("Glasses are dark"); // twenty seconds after the last press
  expect(mock.cards[0]).toMatchObject({ status: "answered", answer: 1, answered_via: "glasses" });
  expect(written()).toEqual(["arrived", "shown", "answered"]);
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
  await shipIt();
  await later(19_500);
  expect(below()).toContain("> Ship it");
  await later(1_000);
  expect(shows()).toBe("Glasses are dark");
  expect(mock.cards[0].status).toBe("held");
  await tap("Next");
  expect(shows()).toMatch(/^Glasses show: \d+:\d\d, next test$/); // the bar first
  await tap("Next");
  expect(shows()).toContain("> Ship it");
  await tap("Back");
  expect(shows()).toMatch(/\d, next test$/); // out of the question
  await tap("Back");
  expect(shows()).toBe("Glasses are dark");
  expect(mock.cards[0].status).toBe("held");
  expect(written()).toEqual(["arrived", "shown", "timeout", "looked", "shown", "later"]);
});

it("goes through what is held, then the last card once more, and then the options", async () => {
  await wear();
  await tap("Next");
  expect(shows()).toMatch(/\d, next Options$/);
  await tap("Next");
  expect(shows()).toMatch(/\d, Options \/ Agents \/ choose = open$/);
  await tap("Next");
  expect(shows()).toMatch(BAR_ONLY); // round
  await tap("Back");
  mock.add({ text: "PR 12 merged", source: "github", status: "held" }, 1);
  mock.add({ text: "Build 42 passed. 0\nerrors", source: "ci", status: "held" });
  await tap("Next");
  expect(shows()).toMatch(/\d, next ci, 1 more$/);
  expect(mock.cards.map((card) => card.status)).toEqual(["held", "held"]); // named, not shown
  await tap("Next");
  expect(shows()).toMatch(/\d, ci, next github \/ Build 42/);
  await tap("Next");
  expect(shows()).toMatch(/\d, github, next Options \/ PR 12 merged/);
  expect(mock.cards.map((card) => card.status)).toEqual(["delivered", "delivered"]);
  const shown = shows();
  await tap("Next");
  await tap("Next");
  expect(shows()).toMatch(/\d, next github$/); // past the options
  await tap("Next");
  expect(shows()).toBe(shown);
  await tap("Back");
  await storm(); // comes while the bar is lit
  await later(500);
  expect(below()).toBe(`Glasses show: ${STORM}`);
  await later(19_000);
  expect(below()).toBe(`Glasses show: ${STORM}`);
  await later(1_000);
  expect(shows()).toBe("Glasses are dark");
});

it("listens while you type, and sends something new or a reply", async () => {
  await wear();
  expect(field().value).toBe(""); // always there
  say("What is");
  await later(100);
  expect(shows()).toMatch(/\d \/ What is \/ microphone \/ choose = send$/);
  await later(8_000);
  say("Helm, what is next today?"); // every letter starts the time again
  await later(8_000);
  await tap("Send");
  expect(lens().getByText("Sent. An answer lights up by itself.")).toBeTruthy();
  expect(field().value).toBe("");
  await storm();
  await later(500);
  say("Roll it back");
  await tap("Next"); // nothing to go on to
  expect(shows()).toMatch(/Roll it back \/ microphone \/ choose = send$/);
  fireEvent.submit(field()); // Enter
  await later(100);
  expect(mock.log.filter((entry) => entry.what === "said").map((entry) => [entry.note, entry.card?.text])).toEqual([["what is next today?", undefined], ["Roll it back", STORM.replaceAll(" / ", "\n")]]);
  await later(3_500);
  expect(shows()).toMatch(BAR_ONLY);
  await pick("Agents");
  expect(shows()).toMatch(/\d, Agents \/ microphone \/ choose = send$/);
  expect(document.activeElement).toBe(field());
  say("Oh, never mind");
  await tap("Back");
  expect(shows()).toMatch(BAR_ONLY);
  expect(field().value).toBe("");
  await pick("Agents");
  await tap("Choose");
  expect(lens().getByText("Nothing was said, so nothing was sent.")).toBeTruthy();
  expect(shows()).toMatch(BAR_ONLY);
  await tap("Send");
  expect(lens().getByText("Type what you would say first.")).toBeTruthy();
  expect(mock.log.filter((entry) => entry.what === "said")).toHaveLength(2);
});

it("keeps what you typed when the time is up, and sends nothing by itself", async () => {
  await wear();
  say("Helm, what is next");
  await later(30_500);
  expect(shows()).toBe("Glasses are dark");
  expect([field().value, mock.log]).toEqual(["Helm, what is next", []]);
  await tap("Send");
  expect(mock.log.at(-1)).toMatchObject({ what: "said", note: "what is next" });
});

it("takes the name of an answer, and says when nothing listens", async () => {
  mock.features = { ...mock.features, agents: false };
  await wear();
  say("Good morning");
  expect(lens().getByText(/^Nothing is listening\. Switch on Search, To-dos, Calendar or Agents\.$/)).toBeTruthy();
  await tap("Send");
  expect(lens().getByText(/^Nothing is listening\./)).toBeTruthy();
  expect([shows(), mock.log]).toEqual(["Glasses are dark", []]);
  await shipIt(); // can be answered all the same
  await later(500);
  say("perhaps");
  await tap("Send");
  expect(lens().getByText("“perhaps” is not one of the answers.")).toBeTruthy();
  expect(field().value).toBe("perhaps");
  say("wait");
  await tap("Send");
  expect(mock.cards[0]).toMatchObject({ status: "answered", answer: 1, answered_via: "glasses" });
  expect(field().value).toBe("");
});

it("on a phone on its side, brings up the text bar only when you press Say", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  await wear();
  expect(lens().queryByRole("textbox")).toBeNull();
  await tap("Say");
  expect(document.activeElement).toBe(field());
  say("Helm, what is next?");
  await tap("Send");
  expect(mock.log.at(-1)).toMatchObject({ what: "said", note: "what is next?" });
  await later(100);
  expect(lens().queryByRole("textbox")).toBeNull();
});

it("brings up the to-do list, goes round it, and speaks about an item", async () => {
  mock.features = { ...mock.features, todo: true };
  await wear();
  await pick("To-do list");
  expect(shows()).toMatch(/\d, To-do list, next Options \/ Nothing to do$/);
  await tap("Choose");
  say("What was on it yesterday?");
  await tap("Choose");
  await tap("Next"); // past the answer
  expect(shows()).toMatch(/\d, Options \/ /);
  await later(3_000);
  mock.todos = ["Buy batteries", "Oil the wheel", ...Array.from({ length: 8 }, (_, i) => `Knot ${i}`), "Mend the sail"].map((text) => ({ id: text, text, created_at: "" }));
  await pick("To-do list");
  expect(shows()).toMatch(/, To-do list, next [^/]+ \/ - Buy batteries \/ - Oil the wheel \/ .* \/ 11 \/ p\. 1\/2$/);
  await tap("Next");
  expect(shows()).toMatch(/ \/ - Knot 7 \/ - Mend the sail \/ 11 \/ p\. 2\/2$/);
  await tap("Choose");
  await tap("Back");
  expect(shows()).toMatch(/2\/2$/);
  await tap("Next");
  expect(shows()).toMatch(/1\/2$/);
  await tap("Back");
  expect(shows()).toMatch(BAR_ONLY);
  expect(mock.log.slice(0, 3).map((entry) => [entry.what, entry.note])).toEqual([["command", "todo"], ["said", "What was on it yesterday?"], ["arrived", "held: not urgent"]]);
});

it("shows the calendar", async () => {
  mock.features = { ...mock.features, calendar: true };
  mock.agenda = ["14:00 Dentist", "09:00 Standup"];
  await wear();
  await pick("Calendar");
  expect(shows()).toMatch(/, Calendar, next Options \/ 14:00 Dentist \/ p\. 1\/2$/);
  await tap("Next");
  expect(shows()).toMatch(/ \/ 09:00 Standup \/ p\. 2\/2$/);
  await tap("Back");
  expect(shows()).toMatch(BAR_ONLY);
});

it("has just Next, Choose and Back, and the text bar", async () => {
  await wear();
  expect(lens().getAllByRole("button").map((button) => button.textContent)).toEqual(["Back", "Send", "Choose", "Next"]);
  await tap("Back"); // there is nothing to leave
  expect(shows()).toBe("Glasses are dark");
  await tap("Next");
  expect(shows()).toMatch(BAR_ONLY);
  await tap("Back");
  expect(shows()).toBe("Glasses are dark");
});

it("says what was switched off since the menu came up", async () => {
  mock.features = { ...mock.features, calendar: true };
  await wear();
  await tap("Choose");
  mock.features = { ...mock.features, calendar: false };
  await pick("Calendar");
  expect(shows()).toMatch(/\d, next Options \/ The calendar is off$/);
  await tap("Next");
  expect(shows()).toMatch(/\d, Options \/ /);
  await pick("Agents");
  mock.features = { ...mock.features, agents: false, todo: true };
  say("Good morning");
  await tap("Choose");
  expect(shows()).toMatch(/ \/ Agents are off$/);
  await later(20_500); // they hear of it when they light up again
  await pick("To-do list");
  await tap("Choose");
  mock.features = { ...mock.features, todo: false };
  say("Good morning");
  await tap("Choose");
  expect(lens().getByRole("alert").textContent).toMatch(/Everything that listens is switched off/);
  await later(20_000);
  await tap("Next");
  expect(shows()).toMatch(/^Glasses show: \d+:\d\d$/); // nothing is on, so no options
});

it("shows a quick answer, with the bar still up", async () => {
  mock.features = { ...mock.features, todo: true };
  await wear();
  await pick("To-do list");
  await tap("Choose");
  say("Oil the wheel");
  await tap("Choose");
  await later(500);
  expect(shows()).toMatch(/, To-do list, next Options \/ Done: Oil the wheel \/ \d+:\d\d$/);
  await tap("Choose");
  say("Thanks");
  mock.failNext = { match: "/device/events", status: 500 };
  await tap("Choose");
  expect(lens().getByRole("alert").textContent).toBe("That did not reach the server. Made to fail.");
  expect(field().value).toBe("Thanks"); // to send it again
});

it("is always on, but receives nothing on a hidden page", async () => {
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await wear();
  await shipIt();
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
  const asked = () => mock.requests.filter((request) => request === "GET /v1/device/remote").length;
  beforeEach(() => {
    last = 0;
    mock.features = { ...mock.features, remote: true };
  });

  it("presses Next, in the dark and on what is lit", async () => {
    await wear();
    await watch();
    expect(shows()).toMatch(/^Glasses show: \d+:\d\d/);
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
    expect(shows()).toMatch(/\d, Options \/ > Agents$/);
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
    await watch(1, "choose");
    expect(below()).toBe("Glasses show: PR 12 merged");
    expect(mock.cards.find((card) => card.text === "Ship it?")).toMatchObject({ status: "held", answer: null });
    await watch(3); // the options, the bar, and the round again
    expect(below()).toBe("Glasses show: Ship it? / > Yes / No");
  });

  it("speaks about the card that was lit, also when that has just gone dark", async () => {
    await wear();
    for (const late of [false, true]) {
      await arrive({ text: "Aye", status: "queued" });
      await later(500);
      if (late) await later(20_000);
      expect(below() === "Glasses show: Aye").toBe(!late);
      await watch(1, "listen");
      expect(lens().getByRole("textbox")).toBeTruthy();
      await later(22_000); // longer than the card would have stayed
      await watch(1, "speak", "Who says so?");
      expect(mock.log.at(-1)).toMatchObject({ what: "said", note: "Who says so?", card: { text: "Aye" } });
      await later(20_000);
      expect(shows()).toBe("Glasses are dark");
    }
  });

  it("answers a question by name, and keeps it lit meanwhile", async () => {
    await wear();
    await arrive({ text: "Ship it?", options: ["Yes", "No"], status: "queued" });
    await later(500);
    await watch(1, "listen");
    await later(25_000);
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
    await later(20_000);
    expect(shows()).toBe("Glasses are dark");
    await watch();
    expect(shows()).toBe("Glasses are dark");
    expect(lens().getByRole("status").textContent).toBe("The watch's press came just after the glasses went dark, so it did nothing.");
    await later(2_500);
    await watch();
    expect(shows()).toMatch(/^Glasses show: \d+:\d\d/);
  });

  it("is not asked for while it is switched off", async () => {
    mock.features = { ...mock.features, remote: false };
    await wear();
    await later(11_000);
    expect(asked()).toBe(0);
    mock.features = { ...mock.features, remote: true };
    act(() => void document.dispatchEvent(new Event("visibilitychange"))); // coming back to the page
    await later(500);
    expect(asked()).toBeGreaterThan(0);
  });

  it("says when it cannot be heard, and goes on by itself", async () => {
    await wear();
    mock.failNext = { match: "/device/remote", status: 500 };
    await later(11_000);
    expect(lens().getByRole("alert").textContent).toBe("The watch is not heard. Made to fail. Trying again.");
    await later(5_500);
    await watch();
    expect(shows()).toMatch(/^Glasses show: \d+:\d\d/);
    expect(lens().queryByRole("alert")).toBeNull();
  });
});

it("says when the server cannot be reached, and goes on by itself", async () => {
  await wear();
  mock.failNext = { match: "/device/next", status: 0 };
  await later(11_000);
  expect(lens().getByRole("alert").textContent).toBe("The server did not answer. Trying again.");
  await later(6_000);
  await shipIt();
  await later(500);
  expect(lens().queryByRole("alert")).toBeNull();
  mock.failNext = { match: "/device/events", status: 500 };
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
  expect(shows()).toMatch(/^Glasses show: \d+:[03]0$/);
  await later(5_000);
  expect(shows()).toBe("Glasses are dark");
  mock.features = { ...mock.features, clock: false };
  almost();
  await tap("Next");
  await tap("Back");
  await later(4_000);
  expect(shows()).toBe("Glasses are dark");
  await storm(); // takes over
  await later(500);
  expect(below()).toBe(`Glasses show: ${STORM}`);
});

it("says when the info bar could not be shown", async () => {
  await wear();
  vi.setSystemTime(Date.now() + untilHalfHour(new Date()) - 2_000);
  await tap("Next");
  await tap("Back");
  mock.failNext = { match: "/device/info-bar", status: 500 };
  await later(3_000);
  expect(lens().getByText(/^The info bar could not be shown\./)).toBeTruthy();
  expect(shows()).toBe("Glasses are dark");
});

it("reads a long question to its end before answering it", async () => {
  await wear();
  await arrive({ text: [..."abcdefghijk"].join("\n"), options: ["Yes", "No"], status: "queued" });
  await later(500);
  expect(below()).toBe("Glasses show: a / b / c / d / e / f / g / h / i / p. 1/2");
  await tap("Choose"); // the answers are not up yet
  expect(below()).toMatch(/p\. 1\/2$/);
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
  await tap("Next");
  expect(below()).toBe("Glasses show: j / k / p. 2/2");
  await tap("Next");
  expect(shows()).toMatch(/, Options \/ /);
});

it("shows what an answer brings up, also a note, which has no id to report", async () => {
  await wear();
  await shipIt();
  await later(500);
  const real = Api.prototype.event;
  const sent: string[] = [];
  vi.spyOn(Api.prototype, "event").mockImplementation(async function (this: Api, event) {
    sent.push(event.type);
    const reply = await real.call(this, event);
    return event.type === "answer" ? { ...reply, card: { id: null, title: "", pages: ["Shipped"], side: [], options: [], confirm: false, loops: false } } : reply;
  });
  await tap("Choose");
  await later(200);
  expect(below()).toBe("Glasses show: Shipped");
  expect(sent).toEqual(["answer"]);
});

it("opens the options from the bar, and shows what is chosen there", async () => {
  mock.features = { ...mock.features, todo: true, search: true };
  mock.todos = [{ id: "a", text: "Oil the wheel", created_at: "" }];
  await wear();
  await tap("Choose");
  expect(shows()).toMatch(/\d, next Options$/);
  await tap("Choose");
  expect(shows()).toMatch(/\d, Options \/ > Web search \/ To-do list \/ Agents$/);
  await tap("Next");
  await tap("Choose");
  expect(shows()).toMatch(/, To-do list, next Options \/ - Oil the wheel/);
  await tap("Back");
  expect(shows()).toMatch(BAR_ONLY);
  mock.failNext = { match: "/device/events", status: 500 };
  await tap("Choose");
  await tap("Next");
  await tap("Choose");
  expect(lens().getByRole("alert").textContent).toBe("That did not reach the server. Made to fail.");
});

it("searches the web, and asks on with a reply", async () => {
  mock.features = { ...mock.features, search: true };
  await wear();
  mock.failNext = { match: "/device/events", status: 500 };
  await ask("Web search", "When is high water?");
  expect(lens().getByRole("alert").textContent).toBe("That did not reach the server. Made to fail.");
  await later(10_000);
  await pick("Web search");
  expect(lens().getByRole("textbox")).toHaveProperty("value", "When is high water?"); // to send it again
  await tap("Choose");
  await later(500);
  expect(shows()).toMatch(/, Web search, next Options \/ What the web says about: [^]*water\?/);
  await tap("Choose");
  say("And tomorrow?");
  await tap("Choose");
  await later(500);
  expect(shows()).toContain("And tomorrow?");
  expect(mock.log.filter(({ what }) => what === "searched" || what === "said").map(({ what, note }) => [what, note])).toEqual([["searched", "When is high water?"], ["said", "And tomorrow?"]]);
});
