import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { type Bar, type InfoBarData, LINE_H, OPTION_MAX, SCREEN_H, SCREEN_W, barParts, fit, inWords, listItem, pagesOf, widthOf } from "../../shared/contract.ts";
import { Preview } from "../src/preview.tsx";
import { BOXES_MAX, MAIL_W, type Page, PICTURES_MAX, draw } from "../src/render.ts";

const infoBar: InfoBarData = { hours24: true, utc: 1798148490, offset_min: 0, questions: 1, cards: 3, coming: [], battery: 85, talk: true, menu: [], clock: true };
const BAR: Bar = { time: "21:41", battery: "85", now: "", next: "github", more: 3 };
const STORM = "Storm warning for tonight. The harbour master asks every crew to take the sails down before eight, double the mooring lines and tie up all loose rope on deck. High water is at 23:40.";
const ASK = "Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. Ship it?";
const options = ["Ship it", "Wait", "Ask later"];
const first = (text: string, options: string[] = []) => pagesOf({ text, pages: null, options })[0];
const widest = "W".repeat(OPTION_MAX);
const LIT: Record<string, Partial<Bar>> = {
  options: { now: "Options", next: "", more: 0 },
  menu: { now: "Options", next: "", more: 0 },
  message: { now: "harbour", next: "github", more: 2 },
  question: { now: "deploy-agent", next: "When is high water?", more: 2 },
  list: { now: "To-do list", next: "Options", more: 0 },
  confirm: { now: "deploy-agent", next: "github", more: 1 },
  speaking: { now: "deploy-agent", next: "", more: 0 },
};
/** The pictures in the README are made by this test too: npx vitest run -u */
const PAGES: Record<string, Page | null> = {
  bar: null,
  options: { text: "Web search\nTo-do list\nCalendar\nAgents", dim: true, side: ["choose = open"] },
  menu: { text: "", side: ["Web search", "To-do list", "Calendar", "Agents"], chosen: 1 },
  message: { text: first(STORM), side: ["21:32"] },
  question: { text: first(ASK, options), side: [...options, "Next card"], chosen: 0 },
  list: { text: ["Ask the harbour master about our berth", "Buy rope for the anchor", "Mend the sail"].flatMap((item) => listItem("- ", item)).join("\n"), side: ["3"] },
  confirm: { text: first(ASK, options), side: ["Send?", "Wait", "choose = yes"], chosen: 1 },
  speaking: { text: first(ASK), dim: true, side: ["choose = send"], mic: true },
};
const WIDEST: Page[] = [
  { text: fit("W".repeat(900), 9).join("\n"), side: ["10:59", "p. 1/3"] },
  { text: first("W".repeat(300), [widest, `${widest.slice(1)}a`, "No"]), side: [widest, `${widest.slice(1)}a`, "No", "Next card"], chosen: 3 },
];
afterEach(cleanup);

it("writes the bar: the wearer's clock, the battery, and where in the round they are", () => {
  const bar = (fields: Partial<InfoBarData>) => barParts({ ...infoBar, ...fields });
  expect(bar({})).toEqual({ time: "21:41", battery: "85" });
  expect(bar({ offset_min: 150, hours24: false, battery: null })).toEqual({ time: "12:11", battery: "" });
  expect(inWords({ ...BAR, now: "harbour" })).toBe("21:41, battery 85%, harbour, next github, 3 more");
  expect(inWords({ time: "", battery: "85", now: "", next: "", more: 0 })).toBe("battery 85%");
});

it("keeps everything on the display, apart from each other, and within what the glasses take at once", () => {
  const long = "W".repeat(25);
  const bars = [{ now: long, next: long, more: 30 }, { now: "ci", next: long, more: 1 }, { now: long, next: "ci", more: 0 }, { now: "", next: long, more: 9 }, { now: long, next: "", more: 0 }];
  for (const page of [...Object.values(PAGES), ...WIDEST]) for (const round of bars) {
    const { boxes, pictures } = draw(page, { time: "12:59", battery: "100", ...round });
    expect(boxes.length).toBeLessThanOrEqual(BOXES_MAX);
    expect(pictures.length).toBeLessThanOrEqual(PICTURES_MAX);
    const areas = [
      ...boxes.flatMap(({ x, y, text, frame }) => {
        if (y === 0) { // the spaces in the time's box are for the battery
          const [time, percent] = text.split(/  +/);
          const words = [{ left: x, right: x + widthOf(time), top: y, bottom: LINE_H }];
          return percent ? [...words, { ...words[0], left: x + widthOf(text) - widthOf(percent), right: x + widthOf(text) }] : words;
        }
        const lines = text.split("\n");
        const wide = Math.max(...lines.map(widthOf));
        return { left: x - (frame ? 10 : 0), right: x + Math.max(wide, frame ?? 0), top: y, bottom: y + lines.length * LINE_H };
      }),
      ...pictures.map(({ x, y, size, times = 1 }) => ({ left: x, right: x + (times - 1) * MAIL_W + size, top: y, bottom: y + size })),
    ];
    for (const { left, right, top, bottom } of areas) expect(left >= 0 && right <= SCREEN_W && top >= 0 && bottom <= SCREEN_H).toBe(true);
    areas.forEach((a, i) => areas.slice(i + 1).forEach((b) => expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true)));
  }
});

it("is dark with nothing to show", () => {
  expect(draw(null, null)).toEqual({ boxes: [], pictures: [] });
});

it("has the title of what is lit in bright, the next one on the right, and an envelope for each one after that", () => {
  const top = (bar: Partial<Bar>) => draw(null, { ...BAR, ...bar });
  const { boxes, pictures } = top({ now: "harbour" });
  expect(boxes.map(({ text, dim }) => [text.replace(/ +/, " "), dim])).toEqual([["21:41 85", true], ["github", true], ["harbour", false]]);
  expect(pictures.map(({ name, times }) => [name, times])).toEqual([["battery", undefined], ["mail", 3]]);
  expect(top({ more: 12 }).pictures[1].times).toBe(5);
  const last = top({ more: 0 });
  expect(last.pictures).toHaveLength(1);
  expect(last.boxes[1].x + widthOf("github")).toBe(SCREEN_W - 4);
  const text = top({ now: "What is the best rope for a small anchor?" }).boxes[2].text;
  expect(text).toMatch(/^What is the.*\.\.$/); // it gives way to the next one
  expect(top({ battery: "" }).boxes[0].text).toBe("21:41");
  expect(top({ time: "", battery: "", now: "ci", next: "", more: 0 })).toEqual({ boxes: [{ x: 4, y: 0, text: "ci", dim: false }], pictures: [] });
});

it("has one bright thing next to the text: what is chosen, in a frame", () => {
  const bright = (page: Page) => draw(page, null).boxes.filter(({ dim }) => !dim).map(({ text }) => text).slice(1);
  expect(bright(PAGES.message!)).toEqual([]);
  expect(bright({ ...PAGES.question!, chosen: 2 })).toEqual(["Ask later"]);
  expect(draw({ ...PAGES.question!, chosen: 2 }, BAR).boxes.filter(({ frame }) => frame).map(({ text }) => text)).toEqual(["Ask later"]);
  expect(draw(PAGES.speaking, BAR).boxes.every(({ dim }) => dim)).toBe(true); // the microphone is
  expect(draw(PAGES.menu, BAR).boxes.at(-1)!.x).toBe(14); // without a text it stands on the left
});

it("says in words what is on the glasses", () => {
  const says = (page: Page | null, bar: Bar | null) => {
    cleanup();
    render(<Preview page={page} bar={bar} />);
    return screen.getByRole("img").getAttribute("aria-label");
  };
  expect(says(null, null)).toBe("Glasses are dark");
  expect(says(null, BAR)).toBe("Glasses show: 21:41, battery 85%, next github, 3 more");
  expect(says({ text: "Ship it?", side: ["Yes", "No"], chosen: 1 }, null)).toBe("Glasses show: Ship it? / Yes / > No");
  expect(says({ text: "", side: ["choose = send"], mic: true }, null)).toBe("Glasses show: microphone / choose = send");
});

it("draws each line as wide as on the glasses, and a second line of an item further in", () => {
  render(<Preview page={{ text: "- one\n   two", side: [] }} />);
  const [one, two] = ["- one", "two"].map((text) => screen.getByText(text));
  expect(one.getAttribute("textLength")).toBe(`${widthOf("- one")}`);
  expect(Number(two.getAttribute("x")) - Number(one.getAttribute("x"))).toBe(widthOf("   "));
});

it.each(Object.entries(PAGES))("looks as before: %s", async (name, page) => {
  const svg = /<svg.*<\/svg>/s.exec(renderToStaticMarkup(<Preview page={page} bar={{ ...BAR, ...LIT[name] }} />))![0];
  await expect(`${svg.replaceAll("><", ">\n<")}\n`).toMatchFileSnapshot(`./screens/${name}.svg`);
});
