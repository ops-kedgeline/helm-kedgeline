import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { type Bar, INFO_BAR_DEFAULT, type InfoBarData, LINE_H, OPTION_MAX, SCREEN_H, SCREEN_W, SIDE_W, barParts, clip, fit, inWords, listItem, pagesOf, widthOf } from "../../shared/contract.ts";
import { Preview } from "../src/preview.tsx";
import { BOXES_MAX, type Page, PICTURES_MAX, draw } from "../src/render.ts";

const infoBar: InfoBarData = { show: INFO_BAR_DEFAULT, utc: 1798148490, offset_min: 0, questions: 1, cards: 3, battery: 85, talk: true, menu: [], controls: INFO_BAR_DEFAULT.controls };
const BAR: Bar = { time: "21:41", battery: "85", waiting: "4" };
const STORM = "Storm warning for tonight. The harbour master asks every crew to take the sails down before eight, double the mooring lines and tie up all loose rope on deck. High water is at 23:40.";
const ASK = "Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. Ship it?";
const options = ["Ship it", "Wait", "Ask later"];
const first = (text: string, options: string[] = []) => pagesOf({ text, pages: null, options })[0];
const widest = "W".repeat(OPTION_MAX);
/** The pictures in the README are made by this test too: npx vitest run -u */
const PAGES: Record<string, Page | null> = {
  bar: null,
  wheel: { text: "", side: [], wheel: true },
  menu: { text: "", side: ["Web search", "To-do list", "Calendar", "Agents"], chosen: 1, wheel: true },
  message: { text: first(STORM), side: ["harbour", "21:32", "1/4"] },
  question: { text: first(ASK, options), side: [...options, "Next card"], chosen: 0 },
  list: { text: ["Ask the harbour master about our berth", "Buy rope for the anchor", "Mend the sail"].flatMap((item) => listItem("- ", item)).join("\n"), side: ["To-do list", "3"] },
  confirm: { text: first(ASK, options), side: ["Send?", "Wait", "choose = yes"], chosen: 1 },
  speaking: { text: first(ASK), dim: true, side: ["choose = send"], mic: true },
};
const WIDEST: Page[] = [
  { text: fit("W".repeat(900), 9).join("\n"), side: [clip("the-deploy-agent", SIDE_W), "10:59", "9/12", "p. 1/3"] },
  { text: first("W".repeat(300), [widest, `${widest.slice(1)}a`, "No"]), side: [widest, `${widest.slice(1)}a`, "No", "Next card"], chosen: 3 },
];
afterEach(cleanup);

it("writes the bar: what is on, the wearer's clock, and at most 9+", () => {
  const bar = (fields: Partial<InfoBarData>, show = {}) => barParts({ ...infoBar, ...fields, show: { ...INFO_BAR_DEFAULT, ...show } });
  expect(bar({})).toEqual(BAR);
  expect(bar({ offset_min: 150 }, { hours24: false })).toEqual({ ...BAR, time: "12:11" });
  expect(bar({ battery: null, questions: 9 })).toEqual({ time: "21:41", battery: "", waiting: "9+" });
  expect(bar({ questions: 0, cards: 0 })).toEqual({ ...BAR, waiting: "" });
  expect(bar({ questions: 0, cards: 0 }, { time: false, battery: false })).toEqual({ time: "", battery: "", waiting: "0" }); // never empty
  expect(inWords(BAR)).toBe("21:41, battery 85%, 4 waiting");
  expect(inWords({ ...BAR, time: "", waiting: "" })).toBe("battery 85%");
});

it("keeps everything on the display, apart from each other, and within what the glasses take at once", () => {
  for (const page of [...Object.values(PAGES), ...WIDEST]) {
    const { boxes, pictures } = draw(page, { time: "12:59", battery: "100", waiting: "9+" });
    expect(boxes.length).toBeLessThanOrEqual(BOXES_MAX);
    expect(pictures.length).toBeLessThanOrEqual(PICTURES_MAX);
    const areas = [
      ...boxes.map(({ x, y, text, frame }) => {
        const lines = text.split("\n");
        const wide = Math.max(...lines.map(widthOf));
        return { left: x - (frame ? 10 : 0), right: x + Math.max(wide, frame ?? 0), top: y, bottom: y + lines.length * LINE_H };
      }),
      ...pictures.map(({ x, y, size }) => ({ left: x, right: x + size, top: y, bottom: y + size })),
    ];
    for (const { left, right, top, bottom } of areas) expect(left >= 0 && right <= SCREEN_W && top >= 0 && bottom <= SCREEN_H).toBe(true);
    areas.forEach((a, i) => areas.slice(i + 1).forEach((b) => expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true)));
  }
});

it("is dark with nothing to show, and moves the battery over when nothing waits", () => {
  expect(draw(null, null)).toEqual({ boxes: [], pictures: [] });
  const { boxes, pictures } = draw(null, { ...BAR, waiting: "" });
  expect(boxes.at(-1)!.x + widthOf("85")).toBe(572);
  expect(pictures.map(({ name }) => name)).toEqual(["battery"]);
});

it("has one bright thing on the right: the first, or what is chosen", () => {
  const bright = (page: Page) => draw(page, BAR).boxes.filter(({ dim }) => !dim).map(({ text }) => text).slice(1);
  expect(bright(PAGES.message!)).toEqual(["harbour"]);
  expect(bright({ ...PAGES.question!, chosen: 2 })).toEqual(["Ask later"]);
  expect(draw({ ...PAGES.question!, chosen: 2 }, BAR).boxes.filter(({ frame }) => frame).map(({ text }) => text)).toEqual(["Ask later"]);
  expect(draw(PAGES.speaking, BAR).boxes.every(({ dim }) => dim)).toBe(true); // the microphone is
});

it("says in words what is on the glasses", () => {
  const says = (page: Page | null, bar: Bar | null) => {
    cleanup();
    render(<Preview page={page} bar={bar} />);
    return screen.getByRole("img").getAttribute("aria-label");
  };
  expect(says(null, null)).toBe("Glasses are dark");
  expect(says(null, BAR)).toBe("Glasses show: 21:41, battery 85%, 4 waiting");
  expect(says({ text: "Ship it?", side: ["Yes", "No"], chosen: 1 }, null)).toBe("Glasses show: Ship it? / Yes / > No");
  expect(says({ text: "", side: ["choose = send"], mic: true }, null)).toBe("Glasses show: microphone / choose = send");
  expect(says(PAGES.wheel, null)).toBe("Glasses show: wheel");
});

it("draws each line as wide as on the glasses, and a second line of an item further in", () => {
  render(<Preview page={{ text: "- one\n   two", side: [] }} />);
  const [one, two] = ["- one", "two"].map((text) => screen.getByText(text));
  expect(one.getAttribute("textLength")).toBe(`${widthOf("- one")}`);
  expect(Number(two.getAttribute("x")) - Number(one.getAttribute("x"))).toBe(widthOf("   "));
});

it.each(Object.entries(PAGES))("looks as before: %s", async (name, page) => {
  const svg = /<svg.*<\/svg>/s.exec(renderToStaticMarkup(<Preview page={page} bar={BAR} />))![0];
  await expect(`${svg.replaceAll("><", ">\n<")}\n`).toMatchFileSnapshot(`./screens/${name}.svg`);
});
