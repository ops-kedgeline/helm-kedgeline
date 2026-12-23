import { CARD_LINES, COLS, fit, toAscii, wrap } from "../../shared/contract.ts";

/** ASCII without needless spaces or blank lines, so that four lines always fit one Bluetooth packet. */
export function tidy(text: string): string {
  return toAscii(text)
    .split("\n")
    .map((line) => line.split(" ").filter(Boolean).join(" "))
    .filter(Boolean)
    .join("\n");
}

/** Text for an info card, cut to four lines. `cut` says whether anything was lost. */
export function cardText(input: string): { text: string; cut: boolean } {
  const text = tidy(input);
  if (wrap(text).length <= CARD_LINES) return { text, cut: false };
  return { text: fit(text, CARD_LINES).join("\n"), cut: true };
}

/** `texts` is already in the order to show. */
export function digestText(texts: string[]): string {
  const lines = texts.slice(0, CARD_LINES - 1).map((t) => t.replaceAll("\n", " ").slice(0, COLS).trimEnd());
  return [`${texts.length} new`, ...lines].join("\n");
}

/** The text of a webhook's card, from its template or the payload's best guess. */
export function hookText(hook: { name: string; template: string | null }, payload: unknown): string {
  const text = hook.template
    ? hook.template.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_, path: string) => plain(lookUp(payload, path)))
    : ["text", "message", "title", "subject", "summary"]
        .map((key) => lookUp(payload, key))
        .find((value) => typeof value === "string" && value.trim() !== "");
  return typeof text === "string" && text.trim() !== "" ? text : `${hook.name}: new event`;
}

function lookUp(value: unknown, path: string): unknown {
  for (const key of path.split(".")) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

const plain = (value: unknown) => (["string", "number", "boolean"].includes(typeof value) ? String(value) : "");
