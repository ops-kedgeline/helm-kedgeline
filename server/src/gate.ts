// Which cards may light up the glasses by themselves. The rest waits for the next look.
import { type Card, LIT_PER_HOUR, type Urgency } from "../../shared/contract.ts";

/** Questions and what is urgent, but only so many in an hour. An urgent question always. */
export function decide({ question, urgency }: { question: boolean; urgency: Urgency }, litLastHour: number): Pick<Card, "status" | "gate_reason"> {
  const urgent = urgency === "high";
  if (!question && !urgent) return { status: "held", gate_reason: "held: not urgent" };
  if (!(question && urgent) && litLastHour >= LIT_PER_HOUR) return { status: "held", gate_reason: `held: already ${litLastHour} in the last hour` };
  return { status: "queued", gate_reason: `now: ${urgent ? "high urgency" : "a question"}` };
}
