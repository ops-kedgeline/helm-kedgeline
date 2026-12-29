// Regenerate with: node shared/make_fixtures.ts
import { writeFileSync } from "node:fs";
import { PAGE_LINES, CONTROLS_DEFAULT, SMALL, INFO_BAR_DEFAULT, type InfoBarData, fit, toAscii, barParts, optionRows, pagesOf, wrap } from "./contract.ts";

const texts = [
  "Hi",
  "Build 42 passed. Ship it?",
  "Meeting moved to 3pm, room 4",
  "WWWWWWWWWWWWW ".repeat(12),
  "Storm warning for tonight. The harbour master asks every crew to take the sails down before eight, double the mooring lines and tie up all loose rope on deck. High water is at 23:40.",
  "Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes. Ship it?",
  "W".repeat(300),
  "Supercalifragilisticexpialidocious ok",
  "3 new\ndeploy ok\nPR 12 merged\nrain at 4pm",
  "  spaces   between  words ",
  "\n\nblank lines\n\n",
  "exactly13char next",
  "Caf\u00e9 \u201cr\u00e9sum\u00e9\u201d \u2014 done\u2026 \u{1F680}",
  "",
];
const cases = texts.map((input) => {
  const ascii = toAscii(input);
  return { input, ascii, wrap: wrap(ascii), card: fit(ascii, PAGE_LINES) };
});
writeFileSync(new URL("./fixtures/wrap.json", import.meta.url), JSON.stringify(cases, null, 2) + "\n");

// A question and its options share the screen, depending on how long both are
const release = "Build 42 passed all 318 tests. It changes the log and the billing page, and takes about 2 minutes.";
const undo = "It can be undone for a day, and nobody is signed in right now.";
const questions: [name: string, text: string, options: string[]][] = [
  ["short", "Ship it?", ["Yes", "No"]],
  ["long-options", "When should build 42 go out?", ["Ship it right now", "Tonight at eleven", "Not this week"]],
  ["options-on-two-lines", `${release} ${undo} Ship it?`, ["Ship it", "Wait", "Ask later"]],
  ["options-on-one-line", `${release} ${undo} The last one took 3 tries. Ship it?`, ["Yes", "No", "Later"]],
  ["two-pages", `${release} ${undo} The last one took 3 tries, because the database was busy, so the night is a better time for it. Ship it now all the same?`, ["Ship it", "Wait", "Ask later"]],
  ["last-page-has-text", Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n"), ["Yes"]],
  ["widest", "W".repeat(300), ["W".repeat(18), "X".repeat(18), "Y".repeat(18)]],
];
writeFileSync(new URL("./fixtures/questions.json", import.meta.url), JSON.stringify(questions.map(([name, text, options]) => {
  const pages = pagesOf({ text, pages: null, options });
  return { name, text, options, pages, rows: optionRows(options, pages.at(-1)!.split("\n").length) };
}), null, 2) + "\n");

// Each at half past a minute, so that a slow test still sees the same time
const at = (iso: string) => Date.parse(iso) / 1000;
const all = INFO_BAR_DEFAULT;
const none = { time: false, hours24: false, battery: false, waiting: false, chime: false, timezone: "UTC", controls: CONTROLS_DEFAULT };
const bars: Partial<InfoBarData>[] = [
  { questions: 1, cards: 3 },
  {},
  { show: { ...all, hours24: false }, offset_min: -300, questions: 2 },
  { show: { ...all, hours24: false }, utc: at("2027-01-01T00:07:30Z"), battery: 7 },
  { utc: at("2028-02-29T18:20:30Z"), offset_min: 345, cards: 1 },
  { utc: at("2026-03-01T04:59:30Z"), offset_min: -300, questions: 100, cards: 250, battery: 100 },
  { show: { ...none, time: true } },
  { show: { ...none, waiting: true }, cards: 99 },
  { show: { ...none, battery: true } },
  { show: { ...none, waiting: true } }, // the bar is never empty
];
const drawn = bars.map((given) => {
  const infoBar: InfoBarData = { show: all, utc: at("2026-12-24T21:41:30Z"), offset_min: 0, questions: 0, cards: 0, battery: 85, talk: true, controls: CONTROLS_DEFAULT, ...given };
  return { infoBar, bar: barParts(infoBar) };
});
writeFileSync(new URL("./fixtures/info-bar.json", import.meta.url), JSON.stringify(drawn, null, 2) + "\n");
writeFileSync(new URL("./fixtures/small.json", import.meta.url), JSON.stringify(SMALL, null, 2) + "\n");
