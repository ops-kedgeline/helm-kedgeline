// The space in the middle of the glasses. Modules publish cards to it. It asks the gate which may light up,
// keeps the rest, and brings the wearer's response back to the module that published the card.
// It knows nothing of to-dos, webhooks or agents.
import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import { type Card, type DeviceEvent, type EventReply, INFO_BAR_DEFAULT, type ModuleId, type ScreenCard, afterWakeWord, canTalk, isQuestion, menuOf, sayHint, toScreen, wrap } from "../../shared/contract.ts";
import { type CardRow, QUESTION, findCard, isOpen, toCard } from "./cards.ts";
import type { Sql } from "./db.ts";
import { decide } from "./gate.ts";
import type { ListQuery } from "./input.ts";
import { writeLog } from "./log.ts";
import type { Draft, Module, Reaction } from "./modules/module.ts";
import type { Responses } from "./responses.ts";
import { cardText } from "./text.ts";
import type { Turn, Turns } from "./turns.ts";

const MINUTE = 60_000;
const DEDUPE_MS = 10 * MINUTE;
type Said = DeviceEvent & { type: "said" };

export class Screen {
  #turns: Turns;
  #responses: Responses;
  #modules = new Map<ModuleId, Module>();
  #emptyAt = -1; // changes.count when the queue was last seen empty

  constructor(turns: Turns, responses: Responses) {
    this.#turns = turns;
    this.#responses = responses;
  }

  add(module: Module): void {
    this.#modules.set(module.id, module);
  }

  // From the modules ------------------------------------------------------------

  /** Puts a card on the glasses, or keeps it for later: the gate decides. */
  publish(module: ModuleId, draft: Draft): Promise<{ card: Card; created: boolean }> {
    return this.#turns.changing((turn) => this.put(turn, module, draft));
  }

  /** The same within a turn. */
  async put(turn: Turn, module: ModuleId, draft: Draft, drill = false): Promise<{ card: Card; created: boolean }> {
    const { sql, now } = turn;
    if (draft.idempotency_key) {
      const { rows } = await sql.query<CardRow>("select * from cards where idempotency_key = $1", [draft.idempotency_key]);
      if (rows[0]) return { card: toCard(rows[0]), created: false };
    }
    const { text, body } = fitting(draft);
    if (draft.dedupe_key) {
      const { rows } = await sql.query<CardRow>(
        `update cards set repeats = repeats + 1, text = $1, body = $2 where seq = (
          select max(seq) from cards where source = $3 and dedupe_key = $4
            and (status in ('queued', 'held') or created_at > $5))
         returning *`,
        [text, body, draft.source, draft.dedupe_key, new Date(now.getTime() - DEDUPE_MS).toISOString()],
      );
      if (rows[0]) {
        await writeLog(sql, now, { what: "repeated", card: rows[0] });
        return { card: toCard(rows[0]), created: false };
      }
    }
    const searchable = [draft.text, text, body ?? ""].join("\n"); // before cutting as well, so that rules can match all of it
    const urgency = draft.urgency ?? "normal";
    const verdict = draft.asked_for ? ASKED : decide({ source: draft.source, urgency, question: Boolean(draft.options?.length), searchable }, turn.state.gate, now, await countLit(sql, now));
    const card = await insert(turn, module, { ...draft, text, body }, verdict, verdict.status === "queued" && !draft.asked_for);
    await writeLog(sql, now, { what: "arrived", card, note: verdict.gate_reason, drill });
    return { card, created: true };
  }

  // For the glasses --------------------------------------------------------------

  /** The card to light up now, or null if none came. Asks the database only when something changed. */
  async next(waitMs: number, client: AbortSignal): Promise<ScreenCard | null> {
    const { changes } = this.#turns;
    const deadline = performance.now() + waitMs;
    while (true) {
      const seen = changes.count;
      if (this.#emptyAt !== seen) {
        const card = await this.#turns.locked(async (turn) => {
          const { rows } = await turn.sql.query<CardRow>(`select * from cards where status = 'queued' order by ${QUESTION} desc, urgency = 'high' desc, seq limit 1`);
          return rows[0] ? laidOut(turn, toCard(rows[0])) : null;
        });
        if (card) return card;
        this.#emptyAt = seen;
      }
      const left = deadline - performance.now();
      if (left <= 0 || client.aborted) return null;
      await changes.after(seen, left, client);
    }
  }

  /** The wearer went on to what waits: open questions they have not just `seen`, oldest first, then held
   *  cards, high urgency first, then newest. A card is used up by it, a question only by its answer. */
  glance({ event_id, seen }: { event_id: string; seen: string[] }, drill = false): Promise<{ card: ScreenCard | null }> {
    return this.#turns.changing(async (turn) => {
      const { sql, now } = turn;
      if (!(await isNewEvent(sql, now, "glance", event_id))) return firstReply(sql, "glance", event_id);
      await sql.query("update state set last_seen_at = $1 where id = 1", [now.toISOString()]);
      const { rows } = await sql.query<CardRow>(
        `select * from cards
         where (${QUESTION} and status in ('held', 'delivered') and id not in (select value from json_each($1))) or (not ${QUESTION} and status = 'held')
         order by ${QUESTION} desc, case when ${QUESTION} then seq end, urgency = 'high' desc, seq desc limit 1`,
        [JSON.stringify(seen)],
      );
      const card = rows[0] ? toCard(rows[0]) : null;
      if (card && !isQuestion(card)) {
        await sql.query("update cards set status = 'delivered', delivered_at = $2 where id = $1", [card.id, now.toISOString()]);
      }
      const reply = { card: card && laidOut(turn, card) };
      await keepReply(sql, "glance", event_id, reply);
      await writeLog(sql, now, { what: "looked", card: card ?? undefined, drill });
      return reply;
    });
  }

  /** What happened on the glasses. `drill`: the web app plays them. */
  async event(event: DeviceEvent, drill = false): Promise<EventReply> {
    if (event.type === "open") await this.#modules.get(event.module)!.prepare?.();
    if (event.type === "said" && !event.card_id && !event.module) await this.#opened(event.text)?.prepare?.();
    return this.#turns.changing(async (turn): Promise<EventReply> => {
      const { sql, now, on } = turn;
      if (event.type === "said" && !canTalk(on)) throw new HTTPException(403, { message: "Everything that listens is switched off in Helm." });
      if (!(await isNewEvent(sql, now, "event", event.event_id))) {
        return { ...(await firstReply<EventReply | null>(sql, "event", event.event_id)), applied: false };
      }
      const battery = "battery" in event ? (event.battery ?? null) : null;
      await sql.query("update state set last_seen_at = $1, battery = coalesce($2, battery) where id = 1", [now.toISOString(), battery]);
      if (event.type === "status") return { applied: true };

      if (event.type === "open" || event.type === "said" || event.type === "answer") {
        const card = event.type === "open" ? await this.#chosen(turn, event.module, drill) : event.type === "said" ? await this.#heard(turn, event, drill) : await this.#answered(turn, event.card_id, event.option, "glasses", drill);
        if (card === false) return { applied: false };
        const reply = { applied: true, ...(card && { card }) };
        await keepReply(sql, "event", event.event_id, reply);
        return reply;
      }

      const card = await findCard(sql, event.card_id);
      if (event.type !== "delivered" && !isQuestion(card)) throw new HTTPException(422, { message: `Only a question can have a ${event.type} event.` });
      if (!isOpen(card)) return { applied: false };
      if (event.type === "delivered") {
        await sql.query("update cards set status = 'delivered', delivered_at = coalesce(delivered_at, $2) where id = $1", [card.id, now.toISOString()]);
      } else {
        const why = event.type === "later" ? "put off on the glasses" : "not answered in time on the glasses";
        await sql.query("update cards set status = 'held', gate_reason = $2 where id = $1", [card.id, `held: ${why}`]);
      }
      await writeLog(sql, now, { what: event.type === "delivered" ? "shown" : event.type, card, drill });
      return { applied: true };
    });
  }

  // For the web app and the agents -------------------------------------------------

  /** The card. With `waitMs`, holds a question until it is closed, the time is up, or the client leaves. */
  async get(id: string, waitMs: number, client: AbortSignal): Promise<Card> {
    const { changes, clock } = this.#turns;
    const deadline = performance.now() + waitMs;
    while (true) {
      const seen = changes.count;
      const card = await this.#turns.locked(async (turn) => {
        const found = await findCard(turn.sql, id);
        if (found.status === "answered") await this.#responses.collected(turn, id);
        return found;
      });
      const left = deadline - performance.now();
      if (!isQuestion(card) || !isOpen(card) || left <= 0 || client.aborted) return card;
      const untilExpiry = card.expires_at ? Date.parse(card.expires_at) - clock().getTime() : Infinity;
      await changes.after(seen, Math.min(left, Math.max(untilExpiry, 1)), client);
    }
  }

  list(filter: z.output<typeof ListQuery>): Promise<Card[]> {
    return this.#turns.locked(async ({ sql }) => {
      if (filter.before) await findCard(sql, filter.before);
      const { rows } = await sql.query<CardRow>(
        `select * from cards where ($1 is null or status = $1) and ($2 is null or (${QUESTION}) = $2)
          and ($3 is null or seq < (select seq from cards where id = $3))
         order by seq desc limit $4`,
        [filter.status ?? null, filter.questions ?? null, filter.before ?? null, filter.limit],
      );
      return rows.map(toCard);
    });
  }

  /** From the web app. */
  answer(id: string, option: number): Promise<Card> {
    return this.#turns.changing(async (turn) => {
      if ((await this.#answered(turn, id, option, "web")) === false) {
        throw new HTTPException(409, { message: `This question is already ${(await findCard(turn.sql, id)).status}.` });
      }
      return findCard(turn.sql, id);
    });
  }

  dismiss(id: string): Promise<Card> {
    return this.#turns.changing(async ({ sql, now }) => {
      const card = await findCard(sql, id);
      if (card.status === "answered" || card.status === "expired") throw new HTTPException(409, { message: `This card is already ${card.status}.` });
      if (card.status === "dismissed") return card;
      await sql.query("update cards set status = 'dismissed' where id = $1", [id]);
      await writeLog(sql, now, { what: "dismissed", card });
      return findCard(sql, id);
    });
  }

  // Responses ------------------------------------------------------------------------

  /** Words about a card go to its module. With no card they open a module, or go to an agent after the wake word. */
  async #heard(turn: Turn, event: Said, drill: boolean): Promise<ScreenCard | undefined> {
    const { sql, now, on } = turn;
    const said = afterWakeWord(event.text);
    const text = said ?? event.text;
    if (event.card_id) {
      const card = await findCard(sql, event.card_id);
      const reply = await this.#respond(turn, { card, page: event.page ?? 0, option: null, text });
      await writeLog(sql, now, { what: reply === false ? "unheard" : "said", card, note: reply === false ? event.text : text, drill });
      return reply === false ? note(OFF[card.module === "search" ? "search" : "agents"]!) : reply;
    }
    if (event.module) return this.#asked(turn, this.#modules.get(event.module)!, event.text, drill);
    const module = this.#opened(event.text);
    if (module?.open && on[module.id]) {
      await writeLog(sql, now, { what: "command", note: event.text, drill });
      return this.#shown(turn, module.id, await module.open(turn));
    }
    if (said !== null && on.agents) return this.#asked(turn, this.#modules.get("agents")!, text, drill);
    const any = said === null && !module ? [...this.#modules.values()].find(({ id, takesAnything }) => takesAnything && on[id]) : undefined;
    if (any) return this.#asked(turn, any, text, drill);
    await writeLog(sql, now, { what: "unheard", note: event.text, drill });
    if (module) return note(OFF[module.id]!);
    if (said !== null) return note("Agents are off");
    return note(sayHint(on));
  }

  /** Words for this module, about no card. */
  async #asked(turn: Turn, module: Module, text: string, drill: boolean): Promise<ScreenCard | undefined> {
    if (!module.ask) throw new HTTPException(422, { message: "module: takes no words." });
    const { sql, now, on } = turn;
    await writeLog(sql, now, { what: !on[module.id] ? "unheard" : module.id === "search" ? "searched" : "said", note: text, drill });
    if (!on[module.id]) return note(OFF[module.id]!);
    await module.ask(turn, text);
  }

  /** Chosen in the menu. */
  async #chosen(turn: Turn, id: ModuleId, drill: boolean): Promise<ScreenCard> {
    const module = this.#modules.get(id)!;
    if (!module.open) throw new HTTPException(422, { message: "module: can't be opened." });
    if (!turn.on[id]) return note(OFF[id]!); // switched off since the menu came up
    await writeLog(turn.sql, turn.now, { what: "command", note: menuOf(turn.on).find((item) => item.id === id)?.name ?? id, drill });
    return this.#shown(turn, id, await module.open(turn));
  }

  /** The module that these words open. After the wake word they are for the agents. */
  #opened(text: string): Module | undefined {
    if (afterWakeWord(text) !== null) return undefined;
    return [...this.#modules.values()].find(({ opensOn }) => opensOn?.test(text));
  }

  /** Closes the question. False if it was closed already. */
  async #answered(turn: Turn, id: string, option: number, via: "glasses" | "web", drill = false): Promise<ScreenCard | undefined | false> {
    const { sql, now } = turn;
    const card = await findCard(sql, id);
    if (!isQuestion(card)) throw new HTTPException(422, { message: "Only a question can be answered." });
    if (option >= card.options.length) throw new HTTPException(422, { message: `option must be from 0 to ${card.options.length - 1}.` });
    if (!isOpen(card)) return false;
    await sql.query("update cards set status = 'answered', answer = $2, answered_via = $3, answered_at = $4 where id = $1", [id, option, via, now.toISOString()]);
    await writeLog(sql, now, { what: "answered", card, note: card.options[option], drill });
    return (await this.#respond(turn, { card, page: 0, option: card.options[option], text: null })) || undefined;
  }

  async #respond(turn: Turn, reaction: Reaction): Promise<ScreenCard | undefined | false> {
    const { module } = reaction.card;
    const reply = await this.#modules.get(module)!.respond(turn, reaction);
    if (!reply) return reply === false ? false : undefined;
    return this.#shown(turn, module, reply);
  }

  /** A card the wearer asked for: it lights up right away, whatever the gate says, and doesn't count for its limit. */
  async #shown(turn: Turn, module: ModuleId, draft: Draft): Promise<ScreenCard> {
    return laidOut(turn, await insert(turn, module, { ...draft, ...fitting(draft) }, { ...ASKED, status: "delivered" }, false));
  }
}

const ASKED = { status: "queued", gate_reason: "now: the wearer asked for it" } as const;
const OFF: Partial<Record<ModuleId, string>> = { agents: "Agents are off", search: "The web search is off", todo: "To-dos are off", calendar: "The calendar is off" };
const note = (text: string): ScreenCard => ({ id: null, pages: [wrap(text).join("\n")], side: [], options: [], confirm: false, loops: false });
const laidOut = ({ state }: Turn, card: Card): ScreenCard => toScreen(card, { ...INFO_BAR_DEFAULT, ...state.info_bar });

/** Nothing is lost silently: text that was cut goes above the publisher's own details. */
function fitting({ text: given, body, pages, options }: Draft): { text: string; body: string | null } {
  if (pages || options?.length) return { text: given, body: body || null };
  const { text, cut } = cardText(given);
  return { text, body: [cut ? given : null, body].filter(Boolean).join("\n\n") || null };
}

async function insert({ sql, now }: Turn, module: ModuleId, draft: Draft, { status, gate_reason }: Pick<Card, "status" | "gate_reason">, lit: boolean): Promise<Card> {
  const at = now.toISOString();
  const { rows } = await sql.query<CardRow>(
    `insert into cards (id, module, source, text, pages, body, options, confirm, context, urgency, status, gate_reason,
      created_at, delivered_at, expires_at, lit, dedupe_key, idempotency_key)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) returning *`,
    [
      randomUUID(), module, draft.source, draft.text, draft.pages ? JSON.stringify(draft.pages) : null, draft.body ?? null,
      JSON.stringify(draft.options ?? []), draft.confirm ?? false, draft.context == null ? null : JSON.stringify(draft.context),
      draft.urgency ?? "normal", status, gate_reason, at, status === "delivered" ? at : null,
      draft.ttl_s == null ? null : new Date(now.getTime() + draft.ttl_s * 1000).toISOString(),
      lit, draft.dedupe_key ?? null, draft.idempotency_key ?? null,
    ],
  );
  return toCard(rows[0]);
}

/** How many cards the gate let through in the last hour, whatever happened to them since. */
export async function countLit(sql: Sql, now: Date): Promise<number> {
  const { rows } = await sql.query<{ n: number }>("select count(*) as n from cards where lit and created_at > $1", [
    new Date(now.getTime() - 60 * MINUTE).toISOString(),
  ]);
  return rows[0].n;
}

async function isNewEvent(sql: Sql, now: Date, type: "event" | "glance", eventId: string): Promise<boolean> {
  const { rows } = await sql.query(
    "insert into device_events (type, event_id, created_at) values ($1, $2, $3) on conflict do nothing returning event_id",
    [type, eventId, now.toISOString()],
  );
  return rows.length === 1;
}

/** What was answered the first time to an event that came again. */
async function firstReply<T>(sql: Sql, type: "event" | "glance", eventId: string): Promise<T> {
  const { rows } = await sql.query<{ result: T }>("select result from device_events where type = $1 and event_id = $2", [type, eventId]);
  return rows[0].result;
}

async function keepReply(sql: Sql, type: "event" | "glance", eventId: string, reply: object): Promise<void> {
  await sql.query("update device_events set result = $3 where type = $1 and event_id = $2", [type, eventId, JSON.stringify(reply)]);
}
