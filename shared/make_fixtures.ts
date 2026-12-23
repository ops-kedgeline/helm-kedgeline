// Regenerate with: node shared/make_fixtures.ts
import { writeFileSync } from "node:fs";
import { ASK_LINES, CARD_LINES, fit, toAscii, wrap } from "./contract.ts";

const texts = [
  "Hi",
  "Build 42 passed. Ship it?",
  "Meeting moved to 3pm, room 4",
  "WWWWWWWWWWWWW ".repeat(6),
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
  return { input, ascii, wrap: wrap(ascii), card: fit(ascii, CARD_LINES), ask: fit(ascii, ASK_LINES) };
});
writeFileSync(new URL("./fixtures/wrap.json", import.meta.url), JSON.stringify(cases, null, 2) + "\n");
