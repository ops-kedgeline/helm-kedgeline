// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { NEXT_CARD, type InfoBarData, type ScreenCard, barParts } from "../../shared/contract.ts";
import { DARK, LIT_S, OPTIONS, arrived, choices, type Look, type Screen, TALK_S, barOn, keeps, light, open, pageOn, past, press, remote, rest, secondsLit, shown, timeUp, untilHalfHour } from "../src/rules.ts";

const card = (fields: Partial<ScreenCard> = {}): ScreenCard => ({ id: "c", title: "ci", pages: ["Ship it?"], side: [], options: ["Yes", "No"], confirm: false, loops: false, ...fields });

const infoBar: InfoBarData = { hours24: true, utc: 1798148490, offset_min: 0, questions: 1, cards: 2, coming: [{ id: "c", title: "ci" }, { id: "i", title: "github" }, { id: "j", title: "harbour" }], battery: 85, talk: true, menu: [], clock: true };
const nothing: InfoBarData = { ...infoBar, questions: 0, cards: 0, coming: [] };
const MENU: InfoBarData["menu"] = [{ id: "search", name: "Web search", asks: true }, { id: "todo", name: "To-do list" }];
/** What the info bar says about the round: what is lit, what Next brings, and how many wait after that. */
const round = (screen: Screen) => {
  const { now, next, more } = barOn(screen)!;
  return [now, next, more];
};

/** Out of a card or question that was brought up: the bar stays, and what waits is counted anew. */
const toBar = (look: Look, seen = look.seen) => ({ screen: { on: "bar", look }, look: seen });

it("Next goes round the options, only Speak answers, and Back leaves", () => {
  const ask = light(card());
  const second = press(ask, "next").screen;
  expect(pageOn(second)).toEqual({ text: "Ship it?", side: ["Yes", "No"], chosen: 1 });
  const later = { screen: DARK, report: { type: "later", card_id: "c" } };
  expect(press(second, "next")).toEqual({ screen: ask });
  expect(press(second, "speak")).toEqual({ screen: DARK, report: { type: "answer", card_id: "c", option: 1 } });
  expect(press(ask, "back")).toEqual(later);
  expect(timeUp(ask)).toEqual({ screen: DARK, report: { type: "timeout", card_id: "c" } });
});

it("goes back to the bar from what was brought up, and Back on the bar turns it off", () => {
  const look = past(open(infoBar).look, card());
  const ask = light(card(), look);
  expect(press(ask, "back")).toEqual({ ...toBar(look, ["c"]), report: { type: "later", card_id: "c" } });
  expect(press(ask, "speak")).toEqual({ ...toBar(look, []), report: { type: "answer", card_id: "c", option: 0 } }); // it waits no more
  expect(timeUp(ask)).toEqual({ screen: DARK, report: { type: "timeout", card_id: "c" } });
  const info = light(card({ options: [] }), look);
  expect(press(info, "back")).toEqual(toBar(look));
  expect(timeUp(info)).toEqual({ screen: DARK });
  expect(press({ on: "bar", look }, "back")).toEqual({ screen: DARK });
  expect(rest(undefined)).toEqual({ screen: DARK });
});

it("stays lit until twenty seconds after the last press, whatever is up", () => {
  const bar = open({ ...infoBar, menu: MENU });
  expect([0, 4, 20, 60].map((idle) => secondsLit(bar, idle))).toEqual([20, 16, 0, 0]);
  const menu = press(bar, "choose").screen;
  for (const screen of [light(card()), light(card({ options: [] })), press(light(card({ confirm: true })), "speak").screen, { ...menu, on: "options" } as Screen, menu]) {
    expect(secondsLit(screen)).toBe(LIT_S);
    expect(timeUp(screen).screen).toEqual(DARK);
  }
  expect([timeUp(bar), secondsLit(DARK)]).toEqual([{ screen: DARK }, 0]);
});

it("begins the round again once everything that waits was gone past", () => {
  const { left, seen } = open(infoBar, ["c"]).look;
  expect([left, seen]).toEqual([2, ["c"]]);
  const again = open({ ...infoBar, cards: 0 }, ["c"]).look;
  expect([again.left, again.seen]).toEqual([1, []]);
});

it("has “Next card” as the last choice while something else waits", () => {
  const look = past(open(infoBar).look, card());
  const ask = light(card(), look);
  expect(pageOn(ask)).toEqual({ text: "Ship it?", side: ["Yes", "No", NEXT_CARD], chosen: 0 });
  const last = press(press(ask, "next").screen, "next").screen;
  expect(pageOn(last)!.chosen).toBe(2);
  expect(press(last, "next")).toEqual({ screen: ask });
  const on = { screen: { on: "bar", look, asking: true }, glance: look, report: { type: "later", card_id: "c" } };
  expect(press(last, "speak")).toEqual(on);
  expect(remote(last, { move: "choose" })).toEqual(on);
  expect(remote(ask, { move: "speak", text: "next card" })).toEqual(on);
  const careful = light(card({ confirm: true }), look);
  expect(press({ ...careful, option: 2 } as Screen, "speak")).toEqual(on); // nothing to confirm
});

it("has no “Next card” when only this question waits, or nobody knows", () => {
  const alone = past(open({ ...infoBar, cards: 0 }).look, card());
  for (const look of [alone, undefined]) expect(choices({ card: card(), option: 0, look })).toEqual(["Yes", "No"]);
});

it("goes round to the first again with “Next card” on the last question", () => {
  const look: Look = { infoBar: { ...infoBar, questions: 2, cards: 0, coming: [{ id: "a", title: "first" }, { id: "c", title: "ci" }] }, left: 0, seen: ["a", "c"], again: null };
  expect(round({ on: "ask", card: card(), option: 0, look })).toEqual(["ci", "first", 0]);
  const step = press({ on: "ask", card: card(), option: 2, look }, "speak");
  expect(step.glance).toEqual({ ...look, left: 1, seen: ["c"] });
});

it("a remote presses Next and Back like the buttons, and Choose only chooses", () => {
  const ask = light(card());
  const info = light(card({ options: [] }));
  for (const move of ["next", "back"] as const) for (const on of [DARK, ask, info, open(infoBar)]) expect(remote(on, { move })).toEqual(press(on, move));
  expect(remote(ask, { move: "choose" })).toEqual(press(ask, "speak"));
  for (const on of [info, open(infoBar), { on: "wait" }] as Screen[]) expect(remote(on, { move: "choose" })).toBe("There is nothing to choose.");
  expect(remote(DARK, { move: "choose" })).toEqual(press(DARK, "next")); // the bar first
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
  expect(remote(talk.screen, { move: "speak", text: "Aye" })).toEqual({ screen: { on: "wait", look: undefined }, said: { card_id: "c", page: 0 }, look: [] });
  const ask = (remote(light(card()), { move: "listen" }) as { screen: Screen }).screen;
  expect([ask.on, secondsLit(ask)]).toEqual(["ask", TALK_S]);
  expect(secondsLit(press(ask, "next").screen)).toBe(LIT_S);
  expect(remote({ on: "wait" }, { move: "speak", text: "Aye" })).toMatchObject({ screen: { on: "wait" }, said: {} }); // something new
  expect(remote(info, { move: "listen" }, false)).toEqual({ screen: DARK }); // nobody hears
});

it("a question to confirm needs a second Speak, Back goes back to it, and time puts it off", () => {
  const second = press(light(card({ confirm: true })), "next").screen;
  const confirm = press(second, "speak").screen;
  expect(pageOn(confirm)).toEqual({ text: "Ship it?", side: ["Send?", "No", "choose = yes"], chosen: 1 });
  expect(press(confirm, "speak").report).toEqual({ type: "answer", card_id: "c", option: 1 });
  expect(press(confirm, "back")).toEqual({ screen: second }); // at the same answer
  expect(press(confirm, "next")).toEqual({ screen: confirm });
  expect(timeUp(confirm)).toEqual({ screen: DARK, report: { type: "later", card_id: "c" } });
});

it("Next goes past a card that came by itself, and lights the bar in the dark", () => {
  const info = light(card({ options: [], pages: ["Hello"] }));
  expect([pageOn(info), barOn(info)]).toEqual([{ text: "Hello", side: [] }, { time: "", battery: "", now: "ci", next: "", more: 0 }]);
  expect(press(info, "next")).toEqual({ screen: DARK, look: [] }); // the bar, as in the dark
  expect(press(info, "back")).toEqual({ screen: DARK });
  expect(timeUp(info)).toEqual({ screen: DARK });
  expect([pageOn(DARK), barOn(DARK)]).toEqual([null, null]);
});

it("each press brings the next one that waits, and the bar says what comes after it", () => {
  const bar = open(infoBar);
  expect(barOn(bar)).toEqual({ ...barParts(infoBar), now: "", next: "ci", more: 2 });
  expect(pageOn(bar)).toBeNull();
  expect(press(bar, "next")).toEqual({ screen: { ...bar, asking: true }, glance: bar.look });
  expect(press(bar, "back")).toEqual({ screen: DARK });

  let look = past(bar.look, card());
  expect([look.left, look.seen, look.infoBar.questions]).toEqual([2, ["c"], 1]); // it still waits for an answer
  expect(round(light(card(), look))).toEqual(["ci", "github", 1]);
  const info = card({ options: [], id: "i", title: "github" });
  look = past(look, info);
  expect(round(light(info, look))).toEqual(["github", "harbour", 0]);
  const last = card({ options: [], id: "j", title: "harbour" });
  look = past(look, last);
  expect([look.left, look.seen, look.infoBar.cards]).toEqual([0, ["c"], 0]);
  expect(round(light(last, look))).toEqual(["harbour", "", 0]);
  expect(press(light(last, look), "next")).toEqual(toBar(look)); // round to the bar
});

it("counts what waits beyond the titles it has", () => {
  const many = open({ ...infoBar, cards: 30 }).look;
  expect(round({ on: "bar", look: many })).toEqual(["", "ci", 30]);
  expect(round({ on: "bar", look: { ...many, infoBar: { ...many.infoBar, coming: [] } } })).toEqual(["", "", 31]);
});

it("ends the round with the last card once more, and then the options", () => {
  const last = card({ options: [], pages: ["one", "two"], title: "What is a kedge?" });
  const bar = open({ ...nothing, menu: MENU }, [], last);
  expect(round(bar)).toEqual(["", "What is a kedge?", 0]);
  const again = press(bar, "next").screen;
  expect(again).toEqual(light(last, { ...bar.look, again: null }));
  expect(round(again)).toEqual(["What is a kedge?", OPTIONS, 0]);
  const options = press(press(again, "next").screen, "next").screen; // after its second page
  expect([options.on, round(options)]).toEqual(["options", [OPTIONS, "", 0]]);
  expect(pageOn(options)).toEqual({ text: "Web search\nTo-do list", dim: true, side: ["choose = open"] });
  for (const kind of ["next", "back"] as const) expect(press(options, kind)).toMatchObject({ screen: { on: "bar" }, look: [] });
  expect(press(options, "choose").screen).toMatchObject({ on: "menu", option: 0 });
  expect(press(options, "speak").screen).toMatchObject({ on: "talk" });
  const empty = open(nothing);
  expect([round(empty), press(empty, "next")]).toEqual([["", "", 0], toBar(empty.look)]); // nothing is switched on
});

it("Speak talks: something new, or a reply to the card on the screen", () => {
  const { look } = open(infoBar);
  const info = card({ options: [] });
  expect(press(DARK, "speak")).toEqual({ screen: { on: "talk" }, look: [] });
  expect(press({ on: "bar", look }, "speak")).toEqual({ screen: { on: "talk", look } });
  const reply = press(light(info, look), "speak").screen;
  expect(reply).toEqual({ on: "talk", from: light(info, look), look });
  expect([pageOn(reply), secondsLit(reply)]).toEqual([{ text: "Ship it?", dim: true, side: ["choose = send"], mic: true }, TALK_S]);
  expect(press(reply, "next")).toEqual({ screen: reply }); // nothing to go on to
  for (const step of [press(reply, "speak"), timeUp(reply)]) expect(step).toEqual({ screen: { on: "wait", look }, said: { card_id: "c", page: 0 } });
  expect(press(reply, "back")).toEqual({ screen: light(info, look) }); // back to the card
  expect(press({ on: "talk", look }, "speak").said).toEqual({});
  expect(press({ on: "talk", look }, "back")).toEqual(toBar(look));
  expect(press(press(light(info), "speak").screen, "speak")).toEqual({ screen: { on: "wait" }, said: { card_id: "c", page: 0 }, look: [] }); // the bar was not up yet
  expect(press(light(info), "speak", false)).toEqual({ screen: DARK });
  const off = { ...look, infoBar: { ...infoBar, talk: false } };
  expect(press({ on: "bar", look: off }, "speak")).toEqual({ screen: { on: "bar", look: off } });
});

it("after sending, only the bar is lit for a moment", () => {
  const { look } = open(infoBar);
  const wait: Screen = { on: "wait", look };
  expect([pageOn(wait), barOn(wait), secondsLit(wait)]).toEqual([null, { ...barParts(infoBar), now: "", next: "", more: 0 }, 3]);
  expect(timeUp(wait)).toEqual(toBar(look));
  for (const kind of ["next", "speak"] as const) expect(press(wait, kind)).toEqual({ screen: wait });
  expect(press(wait, "back")).toEqual(toBar(look)); // out, as everywhere
});

it("scrolls round a list, and Speak is about the page that is up", () => {
  const { look } = open(infoBar);
  const pages = ["- Buy batteries\n- Oil the wheel", "- Call the harbour master"];
  const first = light(card({ options: [], loops: true, pages, title: "To-do list", side: ["3"] }), look);
  const second = press(first, "next").screen;
  expect([pageOn(first), round(first)]).toEqual([{ text: pages[0], side: ["3", "p. 1/2"] }, ["To-do list", "ci", 2]]);
  expect(pageOn(second)).toEqual({ text: pages[1], side: ["3", "p. 2/2"] });
  expect(press(second, "next")).toEqual({ screen: first });
  expect(press(first, "back")).toEqual(toBar(look));
  const talk = press(second, "speak").screen;
  expect(press(talk, "back")).toEqual({ screen: second });
  expect(press(talk, "speak").said).toEqual({ card_id: "c", page: 1 });
});

it("turns the pages of a long card, and then goes on to the next one that waits", () => {
  const { look } = open(infoBar);
  const long = card({ options: [], pages: ["one", "two"] });
  const second = press(light(long, look), "next");
  expect([pageOn(second.screen), second.glance]).toEqual([{ text: "two", side: ["p. 2/2"] }, undefined]);
  expect(press(second.screen, "next").glance).toEqual(look);
});

it("reads a long question page by page, and answers it on the last", () => {
  const { look } = open(infoBar);
  const long = card({ pages: ["The first part", "and the end?"] });
  const first = light(long, look);
  expect(pageOn(first)).toEqual({ text: "The first part", side: ["p. 1/2"] });
  const last = press(first, "next").screen;
  expect(pageOn(last)).toEqual({ text: "and the end?", side: ["Yes", "No", NEXT_CARD], chosen: 0 });
  expect(press(first, "speak")).toEqual({ screen: first }); // there is nothing to choose yet
  expect(remote(first, { move: "choose" })).toMatch(/^The answers come at the end/);
  expect(press(first, "back")).toEqual({ ...toBar(look), report: { type: "later", card_id: "c" } });
  expect(timeUp(first)).toEqual({ screen: DARK, report: { type: "timeout", card_id: "c" } });
  expect(press(press(last, "next").screen, "speak").report).toEqual({ type: "answer", card_id: "c", option: 1 });
});

it("keeps the last card, but no question, list or note", () => {
  expect(keeps(card({ options: [] }))).toBe(true);
  for (const other of [{}, { options: [], loops: true }, { options: [], id: null }]) expect(keeps(card(other))).toBe(false);
});

it("shows a note from the server, and Speak on it says something new", () => {
  const none = open(nothing).look;
  const text = card({ id: null, title: "", options: [], pages: ["Agents are off"] });
  const note = light(text, shown(none, text));
  expect(pageOn(note)).toEqual({ text: "Agents are off", side: [] });
  expect(press(note, "next")).toMatchObject({ screen: { on: "bar" }, look: [] });
  expect(press(press(note, "speak").screen, "speak").said).toEqual({});
  expect(shown(undefined, text)).toBeUndefined();
});

it("lights the info bar for five seconds at a half hour, and Next goes on from there", () => {
  const half: Screen = { ...open(infoBar), byItself: true };
  expect(round(half)).toEqual(["", "ci", 2]);
  expect(round({ ...open({ ...nothing, menu: MENU }), byItself: true })).toEqual(["", "", 0]); // nobody asked for the options
  expect(pageOn(half)).toBeNull();
  expect(secondsLit(half)).toBe(5);
  expect(timeUp(half)).toEqual({ screen: DARK });
  expect(press(half, "back")).toEqual({ screen: DARK });
  expect(press(half, "next").glance).toEqual(half.look);
});

it("has the info bar on a card that came by itself, and counts what else waits", () => {
  const info = card({ options: [] });
  expect(arrived(infoBar, info)).toEqual({ infoBar, left: 3, seen: [], again: null });
  expect(arrived(infoBar, card())).toEqual({ infoBar, left: 2, seen: ["c"], again: null }); // it is one of those counted
  expect(press(light(info, arrived(nothing, info)), "next")).toMatchObject({ screen: { on: "bar" }, look: [] });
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
  expect(press(DARK, "next")).toEqual({ screen: DARK, look: [] });
  expect(press(DARK, "speak")).toEqual({ screen: { on: "talk" }, look: [] });
});

it("names the button that sends or confirms", () => {
  expect(pageOn({ on: "talk" })).toEqual({ text: "", dim: true, side: ["choose = send"], mic: true });
  const note = light(card({ id: null, options: [], pages: ["Agents are off"] }));
  expect(pageOn(press(note, "speak").screen)!.text).toBe(""); // nobody hears a reply to a note
  expect(pageOn(press(light(card({ confirm: true })), "speak").screen)!.side).toEqual(["Send?", "Yes", "choose = yes"]);
});

it("goes round three questions, one after the other, again and again", () => {
  const ids = ["a", "b", "c"];
  const ask = (id: string) => card({ id, title: id });
  let look = past(open({ ...infoBar, questions: 3, cards: 0, coming: ids.map((id) => ({ id, title: id })) }).look, ask("a"));
  const said = [];
  for (const id of ["b", "c", "a", "b"]) {
    const lit = { on: "ask", card: ask(look.seen.at(-1)!), option: 2, look } as const;
    said.push(round(lit));
    look = past(press(lit, "speak").glance!, ask(id));
  }
  expect(said).toEqual([["a", "b", 1], ["b", "c", 0], ["c", "a", 1], ["a", "b", 0]]);
});

it("opens the options with Choose, from the bar too", () => {
  const bar = open({ ...infoBar, menu: MENU });
  const { look } = bar;
  expect(press(DARK, "choose")).toEqual({ screen: DARK, look: [] }); // the bar first
  const menu = press({ ...bar, byItself: true }, "choose").screen;
  expect([pageOn(menu), round(menu)]).toEqual([{ text: "", side: ["Web search", "To-do list"], chosen: 0 }, [OPTIONS, "", 0]]);
  const second = press(menu, "next").screen;
  expect(pageOn(second)!.chosen).toBe(1);
  expect(press(second, "next").screen).toEqual(menu); // round
  expect(press(menu, "back")).toEqual(toBar(look));
  expect(press(second, "choose")).toEqual({ screen: { on: "wait", look }, open: "todo" });
  const talk = press(menu, "choose").screen;
  expect(talk).toEqual({ on: "talk", look, module: "search" });
  expect(round(talk)).toEqual(["Web search", "", 0]);
  expect(press(talk, "choose")).toEqual({ screen: { on: "wait", look }, said: { module: "search" } });
  expect(press(menu, "speak").screen).toEqual({ on: "talk", look, from: undefined }); // for whoever takes it
});

it("has no wheel without a menu, and Choose replies to a card", () => {
  const bar = open(infoBar);
  expect(press(bar, "choose")).toEqual({ screen: bar });
  expect(remote(bar, { move: "choose" })).toBe("There is nothing to choose.");
  const info = light(card({ options: [] }));
  expect(press(info, "choose")).toEqual(press(info, "speak"));
  const withMenu = open({ ...infoBar, menu: MENU });
  expect(remote(withMenu, { move: "choose" })).toEqual(press(withMenu, "choose"));
  const menu = press(withMenu, "choose").screen;
  expect(remote(menu, { move: "speak", text: "high water?" })).toMatchObject({ screen: { on: "wait" }, said: {} });
});
