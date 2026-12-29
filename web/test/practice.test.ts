// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { CONTROLS_DEFAULT, MIC, INFO_BAR_DEFAULT, type InfoBarData, type ScreenCard, barParts } from "../../shared/contract.ts";
import { ASK_S, CARD_S, READ, HALF_HOUR_S, DARK, GLANCE_S, arrived, type Screen, TALK_S, BAR_S, barOn, keep, light, linesOn, open, past, press, remote, secondsLit, shown, timeUp, untilHalfHour } from "../src/practice.ts";

const card = (fields: Partial<ScreenCard> = {}): ScreenCard => ({ id: "c", pages: ["Ship it?"], options: ["Yes", "No"], rows: (fields.options ?? ["Yes", "No"]).map(() => 1), confirm: false, loops: false, ...fields });

it("keeps the times of the script on the glasses", () => {
  const lua = readFileSync(new URL("../../device/main.lua", import.meta.url), "utf8");
  expect(lua).toContain(`local CARD_S = ${CARD_S} `);
  expect(lua).toContain(`local ASK_S = ${ASK_S} `);
  expect(lua).toContain(`local READ = ${READ} `);
  expect(lua).toContain(`local BAR_S = ${BAR_S} `);
  expect(lua).toContain(`local TALK_S = ${TALK_S} `);
  expect(lua).toContain(`local HALF_HOUR_S = ${HALF_HOUR_S} `);
  expect(lua).toContain(`local GLANCE_S = ${GLANCE_S} `);
  expect([light(card({ options: [] })), light(card())].map(secondsLit)).toEqual([CARD_S, ASK_S]);
});

const infoBar: InfoBarData = { show: INFO_BAR_DEFAULT, utc: 1798148490, offset_min: 0, questions: 1, cards: 2, battery: 85, talk: true, controls: CONTROLS_DEFAULT };

it("Next goes through the options and then past the question, and only Speak answers", () => {
  const ask = light(card());
  const second = press(ask, "next").screen;
  expect(linesOn(second)).toEqual(["Ship it?", "  Yes", "> No "]);
  const later = { screen: DARK, report: { type: "later", card_id: "c" } };
  expect(press(second, "next")).toEqual(later);
  expect(press(second, "speak")).toEqual({ screen: DARK, report: { type: "answer", card_id: "c", option: 1 } });
  expect(press(ask, "back")).toEqual(later);
  expect(timeUp(ask)).toEqual({ screen: DARK, report: { type: "timeout", card_id: "c" } });
});

it("a remote presses Next and Back like the buttons, and Choose only chooses", () => {
  const ask = light(card());
  const info = light(card({ options: [] }));
  for (const move of ["next", "back"] as const) for (const on of [DARK, ask, info, open(infoBar)]) expect(remote(on, { move })).toEqual(press(on, move));
  expect(remote(ask, { move: "choose" })).toEqual(press(ask, "speak"));
  for (const on of [DARK, info, open(infoBar)]) expect(remote(on, { move: "choose" })).toBe("There is nothing to choose.");
});

it("asks for a reload when a newer remote presses something it does not know", () => {
  for (const on of [DARK, light(card())]) expect(remote(on, { move: "hoist" as "next" })).toBe("This page is older than the button you pressed. Reload it.");
});

it("a remote names an answer, and anything else chooses nothing", () => {
  const ask = light(card({ options: ["Ship it", "No"] }));
  const say = (text: string, on: Screen = ask) => remote(on, { move: "speak", text });
  expect(say("no.")).toEqual({ screen: DARK, report: { type: "answer", card_id: "c", option: 1 } });
  expect(say("Ship it!")).toEqual({ screen: DARK, report: { type: "answer", card_id: "c", option: 0 } });
  expect(say("not that")).toBe("“not that” is not one of the answers.");
  expect(say("")).toBe("Nothing was said, so nothing was chosen.");
  expect(say("yes", light(card({ options: ["?", "No"] })))).toBe("“yes” is not one of the answers.");
  expect(say("no", light(card({ pages: ["one", "two"] })))).toBe("The answers come at the end of the question. Next for the rest of it.");
  const confirm = (say("no", light(card({ confirm: true }))) as { screen: Screen }).screen;
  expect(confirm).toMatchObject({ on: "confirm", option: 1 });
  expect(say("Yes", confirm)).toEqual({ screen: DARK, report: { type: "answer", card_id: "c", option: 1 } });
  expect(say("no", confirm)).toEqual({ screen: { on: "ask", card: expect.anything(), option: 1 } });
  expect(say("maybe", confirm)).toBe("Say yes to send it, or no to go back.");
});

it("listening lights the microphone, or keeps a question lit for as long, until the next press", () => {
  const info = light(card({ options: [] }));
  const talk = remote(info, { move: "listen" }) as { screen: Screen };
  expect(talk).toEqual(press(info, "speak"));
  expect(remote(talk.screen, { move: "speak", text: "Aye" })).toEqual({ screen: { on: "wait", look: undefined }, said: { card_id: "c", page: 0 }, look: true });
  const ask = (remote(light(card()), { move: "listen" }) as { screen: Screen }).screen;
  expect([ask.on, secondsLit(ask)]).toEqual(["ask", TALK_S]);
  expect(secondsLit(press(ask, "next").screen)).toBe(ASK_S);
  expect(remote({ on: "wait" }, { move: "speak", text: "Aye" })).toMatchObject({ screen: { on: "wait" }, said: {} }); // something new
  expect(remote(info, { move: "listen" }, false)).toEqual({ screen: DARK }); // nobody hears
});

it("a question to confirm needs a second Speak, Next goes back to it, and time puts it off", () => {
  const second = press(light(card({ confirm: true })), "next").screen;
  const confirm = press(second, "speak").screen;
  expect(linesOn(confirm)).toEqual(["Send?", "No", "speak = yes"]);
  expect(press(confirm, "speak").report).toEqual({ type: "answer", card_id: "c", option: 1 });
  for (const kind of ["next", "back"] as const) expect(press(confirm, kind)).toEqual({ screen: second }); // at the same answer
  expect(timeUp(confirm)).toEqual({ screen: DARK, report: { type: "later", card_id: "c" } });
});

it("Next goes past a card that came by itself, and lights the bar in the dark", () => {
  const info = light(card({ options: [], pages: ["Hello"] }));
  expect([linesOn(info), barOn(info)]).toEqual([["Hello"], []]);
  for (const kind of ["next", "back"] as const) {
    expect(press(info, kind)).toEqual({ screen: DARK });
  }
  expect(timeUp(info)).toEqual({ screen: DARK });
  expect([linesOn(DARK), barOn(DARK)]).toEqual([[], []]);
});

it("each press brings the next one that waits, below the bar, until none is left", () => {
  const bar = open(infoBar);
  expect(barOn(bar)).toEqual(barParts(infoBar));
  expect([linesOn(bar), secondsLit(bar)]).toEqual([[], BAR_S]);
  expect(press(bar, "next")).toEqual({ screen: bar, glance: bar.look });
  expect(press(bar, "back")).toEqual({ screen: DARK });
  expect(timeUp(bar)).toEqual({ screen: DARK });

  let look = past(bar.look, card());
  expect([look.left, look.seen, look.infoBar.questions]).toEqual([2, ["c"], 1]); // it still waits for an answer
  expect(press(press(light(card(), look), "next").screen, "next")).toEqual({ screen: { on: "bar", look }, glance: look, report: { type: "later", card_id: "c" } });
  const info = card({ options: [], id: "i" });
  look = past(past(look, info), info);
  expect([look.left, look.seen, look.infoBar.cards]).toEqual([0, ["c"], 0]);
  expect(barOn(light(info, look))).toEqual(barParts({ ...infoBar, cards: 0 }));
  expect(press(light(info, look), "next")).toEqual({ screen: DARK });
  const { look: empty } = open({ ...infoBar, questions: 0, cards: 0 });
  expect(press({ on: "bar", look: empty }, "next")).toEqual({ screen: DARK, last: { ...empty, some: true } });
});

it("Speak talks: something new, or a reply to the card on the screen", () => {
  const { look } = open(infoBar);
  const info = card({ options: [] });
  expect(press(DARK, "speak")).toEqual({ screen: { on: "talk" }, look: true });
  expect(press({ on: "bar", look }, "speak")).toEqual({ screen: { on: "talk", look } });
  const reply = press(light(info, look), "speak").screen;
  expect(reply).toEqual({ on: "talk", from: light(info, look), look });
  expect([linesOn(reply), secondsLit(reply)]).toEqual([[MIC, "speak = send"], TALK_S]);
  for (const step of [press(reply, "next"), timeUp(reply)]) expect(step).toEqual({ screen: { on: "wait", look }, said: { card_id: "c", page: 0 } });
  expect(press(reply, "back")).toEqual({ screen: light(info, look) }); // back to the card
  expect(press({ on: "talk", look }, "next").said).toEqual({});
  expect(press({ on: "talk", look }, "back")).toEqual({ screen: DARK });
  expect(press(press(light(info), "speak").screen, "next")).toEqual({ screen: { on: "wait" }, said: { card_id: "c", page: 0 }, look: true }); // the bar was not up yet
  expect(press(light(info), "speak", false)).toEqual({ screen: DARK });
  const off = { ...look, infoBar: { ...infoBar, talk: false } };
  expect(press({ on: "bar", look: off }, "speak")).toEqual({ screen: DARK });
});

it("after sending, only the bar is lit for a moment", () => {
  const { look } = open(infoBar);
  const wait: Screen = { on: "wait", look };
  expect([linesOn(wait), barOn(wait), secondsLit(wait)]).toEqual([[], barParts(infoBar), 3]);
  expect(timeUp(wait)).toEqual({ screen: DARK });
  for (const kind of ["next", "speak"] as const) expect(press(wait, kind)).toEqual({ screen: wait });
  expect(press(wait, "back")).toEqual({ screen: DARK }); // out, as everywhere
});

it("scrolls round a list, and Speak is about the page that is up", () => {
  const { look } = open(infoBar);
  const pages = ["- Buy batteries\n- Oil the wheel\n1/2", "- Call the harbour \n  master          \n2/2"];
  const first = light(card({ options: [], loops: true, pages }), look);
  const second = press(first, "next").screen;
  expect([linesOn(first), barOn(first), secondsLit(first)]).toEqual([["- Buy batteries", "- Oil the wheel", "1/2"], barParts(infoBar), ASK_S]);
  expect(linesOn(second)).toEqual(["- Call the harbour ", "  master          ", "2/2"]); // as the server laid them out
  expect(press(second, "next")).toEqual({ screen: first });
  for (const step of [press(first, "back"), timeUp(first)]) expect(step).toEqual({ screen: DARK });
  const talk = press(second, "speak").screen;
  expect(press(talk, "back")).toEqual({ screen: second });
  expect(press(talk, "next").said).toEqual({ card_id: "c", page: 1 });
});

it("turns the pages of a long card, and then goes on to the next one that waits", () => {
  const { look } = open(infoBar);
  const long = card({ options: [], pages: ["one\n1/2", "two\n2/2"] });
  const second = press(light(long, look), "next");
  expect([linesOn(second.screen), second.glance]).toEqual([["two", "2/2"], undefined]);
  expect(press(second.screen, "next").glance).toEqual(look);
  expect([light(long, look), second.screen].map(secondsLit)).toEqual([ASK_S, CARD_S]);
});

it("stays lit for as long as reading takes", () => {
  const text = (length: number) => "x".repeat(length);
  expect(secondsLit(light(card({ options: [], pages: [text(CARD_S * READ)] })))).toBe(CARD_S);
  expect(secondsLit(light(card({ options: [], pages: [text(200)] })))).toBe(200 / READ);
  expect(secondsLit(light(card({ options: [], pages: [text(200), "end"] })))).toBe(200 / READ);
  const question = card({ pages: [text(150)], options: [text(10), text(10), text(10)] });
  expect(secondsLit(light(question))).toBe(183 / READ); // the options are read too, and what stands between them
});

it("reads a long question page by page, and answers it on the last", () => {
  const { look } = open(infoBar);
  const long = card({ pages: ["The first part\n1/2", "and the end?"], rows: [2] });
  const first = light(long, look);
  expect([linesOn(first), secondsLit(first)]).toEqual([["The first part", "1/2"], ASK_S]);
  const last = press(first, "next").screen;
  expect(linesOn(last)).toEqual(["and the end?", "> Yes   No"]);
  expect(press(first, "speak")).toEqual({ screen: last }); // there is nothing to choose yet
  expect(press(first, "back")).toEqual({ screen: DARK, report: { type: "later", card_id: "c" } });
  expect(timeUp(first)).toEqual({ screen: DARK, report: { type: "timeout", card_id: "c" } });
  expect(press(press(last, "next").screen, "speak").report).toEqual({ type: "answer", card_id: "c", option: 1 });
  expect(keep(long)).toBeNull();
});

it("keeps the first page of the last card, but no question, list or note", () => {
  expect(keep(card({ options: [], pages: ["one", "two"] }))?.pages).toEqual(["one"]);
  for (const other of [{}, { options: [], loops: true }, { options: [], id: null }]) expect(keep(card(other))).toBeNull();
});

it("shows a note from the server, and Speak on it says something new", () => {
  const none = open({ ...infoBar, questions: 0, cards: 0 }).look;
  const text = card({ id: null, options: [], pages: ["Agents are off"] });
  const note = light(text, shown(none, text));
  expect([linesOn(note), secondsLit(note)]).toEqual([["Agents are off"], CARD_S]);
  expect(press(note, "next")).toEqual({ screen: DARK });
  expect(press(press(note, "speak").screen, "next").said).toEqual({});
  expect(shown(undefined, text)).toBeUndefined();
});

it("lights the info bar for five seconds at a half hour, and Next goes on from there", () => {
  const half: Screen = { ...open(infoBar), byItself: true };
  expect(barOn(half)).toEqual(barParts(infoBar));
  expect(linesOn(half)).toEqual([]);
  expect([secondsLit(half), secondsLit(open(infoBar))]).toEqual([5, 4]);
  expect(timeUp(half)).toEqual({ screen: DARK });
  expect(press(half, "back")).toEqual({ screen: DARK });
  expect(press(half, "next").glance).toEqual(half.look);
});

it("has the info bar on a card that came by itself, and counts what else waits", () => {
  const info = card({ options: [] });
  expect(arrived(infoBar, info)).toEqual({ infoBar, left: 3, seen: [], some: true });
  expect(arrived(infoBar, card())).toEqual({ infoBar, left: 2, seen: ["c"], some: true }); // it is one of those counted
  expect(press(light(info, arrived({ ...infoBar, questions: 0, cards: 0 }, info)), "next")).toEqual({ screen: DARK });
});

it("knows how long it is until the next full or half hour", () => {
  expect(untilHalfHour(new Date(2026, 11, 24, 21, 59, 45))).toBe(15_000);
  expect(untilHalfHour(new Date(2026, 11, 24, 22, 0, 0))).toBe(1_800_000);
  expect(untilHalfHour(new Date(2026, 11, 24, 22, 29, 59, 900))).toBe(100);
});

it("has no style that hits a whole log entry by its kind", () => {
  const css = readFileSync(new URL("../src/style.css", import.meta.url), "utf8");
  const kinds = [...readFileSync(new URL("../../shared/contract.ts", import.meta.url), "utf8").matchAll(/^ {4}\| "(\w+)"/gm)].map(([, kind]) => kind);
  expect(kinds).toContain("said");
  expect(kinds.filter((kind) => new RegExp(`(^|[\\s,])\\.${kind}\\b`, "m").test(css))).toEqual([]);
});

it("has nothing to go back from in the dark, only something to light up", () => {
  expect(press(DARK, "back")).toEqual({ screen: DARK });
  expect(press(DARK, "next")).toEqual({ screen: DARK, look: true });
  expect(press(DARK, "speak")).toEqual({ screen: { on: "talk" }, look: true });
});

it("names the button that sends or confirms", () => {
  expect(linesOn({ on: "talk" })).toEqual([MIC, "speak = send"]);
  expect(linesOn(press(light(card({ confirm: true })), "speak").screen)).toEqual(["Send?", "Yes", "speak = yes"]);
});
