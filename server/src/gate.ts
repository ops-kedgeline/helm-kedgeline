import type { GateSettings, Kind, Status, Urgency } from "../../shared/contract.ts";

export interface GateInput {
  kind: Kind;
  source: string;
  urgency: Urgency;
  searchable: string; // everything a rule's `contains` may match
}

/** Decides what happens to a new card. Rules in words: docs/contract.md, "Gate". */
export function decide(
  card: GateInput,
  gate: GateSettings,
  now: Date,
  nowLastHour: number,
): { status: Extract<Status, "queued" | "held" | "dropped">; gate_reason: string } {
  const held = (why: string) => ({ status: "held" as const, gate_reason: `held: ${why}` });

  const index = gate.rules.findIndex(
    (rule) =>
      (rule.source === undefined || same(rule.source, card.source)) &&
      (rule.urgency === undefined || rule.urgency === card.urgency) &&
      (rule.contains === undefined || card.searchable.toLowerCase().includes(rule.contains.toLowerCase())),
  );
  const ruleName = `rule ${index + 1}`;
  const action = gate.rules[index]?.action;

  if (action === "drop" && card.kind === "ask") return held(`${ruleName} (asks are never dropped)`);
  if (action === "drop") return { status: "dropped", gate_reason: `dropped: ${ruleName}` };
  if (action === "hold") return held(ruleName);
  if (action === undefined && card.kind === "info" && card.urgency !== "high") return held("not urgent");

  if (!(card.kind === "ask" && card.urgency === "high")) {
    if (gate.quiet && isQuiet(gate.quiet, now)) return held("quiet hours");
    if (nowLastHour >= gate.max_now_per_hour) return held(`already ${nowLastHour} in the last hour`);
  }
  const why = action === "now" ? ruleName : card.urgency === "high" ? "high urgency" : "a question";
  return { status: "queued", gate_reason: `now: ${why}` };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The start minute is quiet, the end minute is not. Works across midnight. */
export function isQuiet(quiet: NonNullable<GateSettings["quiet"]>, now: Date): boolean {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: quiet.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  return quiet.start < quiet.end
    ? time >= quiet.start && time < quiet.end
    : time >= quiet.start || time < quiet.end;
}
