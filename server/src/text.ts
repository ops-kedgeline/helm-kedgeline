import { CARD_LINES, fit, toAscii, wrap } from "../../shared/contract.ts";

/** ASCII without needless spaces or blank lines. */
export function tidy(text: string): string {
  return toAscii(text)
    .split("\n")
    .map((line) => line.split(" ").filter(Boolean).join(" "))
    .filter(Boolean)
    .join("\n");
}

/** Text for a card to read, cut to what its pages hold. `cut` says whether anything was lost. */
export function cardText(input: string): { text: string; cut: boolean } {
  const text = tidy(input);
  if (wrap(text).length <= CARD_LINES) return { text, cut: false };
  return { text: fit(text, CARD_LINES).join("\n"), cut: true };
}
