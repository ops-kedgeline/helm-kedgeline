import { randomBytes, randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import { type Controls, FEATURES, INPUTS, PHOTOS_KEPT, TODOS_MAX, WAKE_WORD, WATCH_DEFAULT, command, isTap, offsetMinutes, todoPages, wrap } from "../../shared/contract.ts";
import type { Card, DeviceEvent, EventReply, Feature, Features, GateSettings, Glance, Helper, Kind, LogEntry, Message, Photo, Status, Todo, Watch, WatchSettings } from "../../shared/contract.ts";
import { sameHash, sha256 } from "./auth.ts";
import { Changes } from "./changes.ts";
import type { Db, Sql } from "./db.ts";
import { decide } from "./gate.ts";
import type { ListQuery, LogQuery, NewAsk, NewCard, NewHook, NewPhoto, TodoChange } from "./input.ts";
import { readLog, writeLog } from "./log.ts";
import { cardText, hookText } from "./text.ts";

const MINUTE = 60_000;
const DEDUPE_MS = 10 * MINUTE;

type Row = Omit<Card, "created_at" | "delivered_at" | "answered_at" | "expires_at"> & {
  created_at: Date;
  delivered_at: Date | null;
  answered_at: Date | null;
  expires_at: Date | null;
};
interface State {
  gate: GateSettings;
  watch: WatchSettings | null;
  features: Partial<Features> | null;
  last_seen_at: Date | null;
  battery: number | null;
}
interface Hook {
  id: string;
  name: string;
  template: string | null;
  secret_hash: string;
  created_at: Date;
  last_used_at: Date | null;
}
interface Draft {
  kind: Kind;
  text: string;
  original: string; // before cutting, so that rules can match all of it
  body: string | null;
  source: string;
  urgency: Card["urgency"];
  options: string[];
  confirm: boolean;
  ttl_s: number | null;
  dedupe_key: string | null;
  idempotency_key: string | null;
}

/** What was switched, or else its default. A switch that no longer exists is left out. */
/** What each press and tap does now: taps nothing, unless they are switched on. */
const controlsNow = (state: Pick<State, "watch" | "features">): Controls => {
  const { controls } = { ...WATCH_DEFAULT, ...state.watch };
  if (switches(state).taps) return controls;
  return Object.fromEntries(INPUTS.map((input) => [input, isTap(input) ? "none" : controls[input]])) as Controls;
};
const switches = ({ features }: Pick<State, "features">): Features =>
  Object.fromEntries(Object.entries(FEATURES).map(([name, first]) => [name, features?.[name as Feature] ?? first])) as Features;

export async function readFeatures(db: Db): Promise<Features> {
  return switches((await db.query<State>("select features from state where id = 1")).rows[0]);
}

const isOpen = (card: { kind: Kind; status: Status }) =>
  card.status === "queued" || card.status === "held" || (card.kind === "ask" && card.status === "delivered");

/** `helperReady`: there is a key for Helm's own agent. Without it that switch counts as off. */
export function createStore(db: Db, clock: () => Date, helperReady = false) {
  const changes = new Changes();
  const switched = (state: Pick<State, "features">): Features => {
    const on = switches(state);
    return { ...on, helper: on.helper && helperReady };
  };

  /**
   * Every use of cards takes the lock on the one `state` row, so they happen one at a time:
   * no two answers, repeats or gate counts can race. Expired cards are closed on the way in.
   */
  function locked<T>(work: (sql: Sql, now: Date, state: State) => Promise<T>): Promise<T> {
    return db.transaction(async (sql) => {
      const { rows } = await sql.query<State>("select gate, watch, features, last_seen_at, battery from state where id = 1 for update");
      const now = clock();
      await sql.query(
        `with gone as (
          update cards set status = 'expired' where expires_at <= $1
            and (status in ('queued', 'held') or (kind = 'ask' and status = 'delivered'))
          returning id, expires_at)
         insert into log (at, what, card_id, drill) select expires_at, 'expired', id, false from gone`,
        [now.toISOString()],
      );
      return work(sql, now, rows[0]);
    });
  }

  /** `locked`, and then wakes the long polls. Even after an error, since the commit may have worked. */
  async function changing<T>(work: Parameters<typeof locked<T>>[0]): Promise<T> {
    try {
      return await locked(work);
    } finally {
      changes.announce();
    }
  }

  async function insert(sql: Sql, now: Date, state: State, draft: Draft, drill = false): Promise<Card> {
    const lastHour = await countLit(sql, now);
    const searchable = [draft.original, draft.text, draft.body ?? ""].join("\n");
    const { status, gate_reason } = decide({ ...draft, searchable }, state.gate, now, lastHour);
    const expires = draft.ttl_s === null ? null : new Date(now.getTime() + draft.ttl_s * 1000).toISOString();
    const { rows } = await sql.query<Row>(
      `insert into cards (id, kind, text, body, source, urgency, options, confirm, status, gate_reason,
        created_at, expires_at, lit, dedupe_key, idempotency_key)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) returning *`,
      [
        randomUUID(), draft.kind, draft.text, draft.body, draft.source, draft.urgency, JSON.stringify(draft.options),
        draft.confirm, status, gate_reason, now.toISOString(), expires, status === "queued",
        draft.dedupe_key, draft.idempotency_key,
      ],
    );
    await writeLog(sql, now, { what: "arrived", card: rows[0], note: gate_reason, drill });
    return toCard(rows[0]);
  }

  /** The card, or null if nothing came. Asks for the database only when something changed. */
  let emptyAt = -1; // changes.count when the queue was last seen empty
  async function next(waitMs: number, client: AbortSignal): Promise<Card | null> {
    const deadline = performance.now() + waitMs;
    while (true) {
      const seen = changes.count;
      if (emptyAt !== seen) {
        const { rows } = await locked((sql) =>
          sql.query<Row>(
            `select * from cards where status = 'queued'
              order by kind = 'ask' desc, urgency = 'high' desc, seq limit 1`,
          ),
        );
        if (rows[0]) return toCard(rows[0]);
        emptyAt = seen;
      }
      const left = deadline - performance.now();
      if (left <= 0 || client.aborted) return null;
      await changes.after(seen, left, client);
    }
  }

  /** With `waitMs`, holds an ask until it is closed, the time is up, or the client leaves. */
  async function get(id: string, waitMs: number, client: AbortSignal): Promise<Card> {
    const deadline = performance.now() + waitMs;
    while (true) {
      const seen = changes.count;
      const card = await locked((sql) => find(sql, id));
      const left = deadline - performance.now();
      if (card.kind === "info" || !isOpen(card) || left <= 0 || client.aborted) return card;
      const untilExpiry = card.expires_at ? Date.parse(card.expires_at) - clock().getTime() : Infinity;
      await changes.after(seen, Math.min(left, Math.max(untilExpiry, 1)), client);
    }
  }

  /** The oldest message no agent has had yet, or null if none came or Helm's own agent gets them. */
  async function nextMessage(waitMs: number, client: AbortSignal): Promise<Message | null> {
    const deadline = performance.now() + waitMs;
    while (true) {
      const seen = changes.count;
      const message = await locked(async (sql, now, state): Promise<Message | null> => {
        const on = switched(state);
        if (!on.agents) throw new HTTPException(403, { message: "Agents are switched off in Helm." });
        if (client.aborted || on.helper) return null; // it would be lost, or is for Helm's own agent
        return takeMessage(sql, now, on);
      });
      const left = deadline - performance.now();
      if (message || left <= 0 || client.aborted) return message;
      await changes.after(seen, left, client);
    }
  }

  return {
    next,
    get,
    nextMessage,

    /** The next message for Helm's own agent. Old ones stay for other agents: a late answer is a surprise, and costs tokens. */
    claim: () =>
      locked(async (sql, now, state) => {
        const on = switched(state);
        return on.agents && on.helper ? takeMessage(sql, now, on, new Date(now.getTime() - 10 * MINUTE)) : null;
      }),

    /** What Helm's own agent used today and this month, in UTC. */
    async used(): Promise<Pick<Helper, "today" | "month">> {
      const today = clock().toISOString().slice(0, 10);
      const { rows } = await db.query<Helper["month"] & { today: number; tokens: number }>(
        `select coalesce(sum(calls), 0)::int as calls, coalesce(sum(input), 0)::int as input,
          coalesce(sum(cached), 0)::int as cached, coalesce(sum(output), 0)::int as output,
          coalesce(sum(calls) filter (where day = $1), 0)::int as today,
          coalesce(sum(input + output) filter (where day = $1), 0)::int as tokens
         from usage where day between $2 and $1`,
        [today, `${today.slice(0, 7)}-01`],
      );
      const { today: calls, tokens, ...month } = rows[0];
      return { today: { calls, tokens }, month };
    },

    /** One call. */
    async addUsage({ input, cached, output }: { input: number; cached: number; output: number }): Promise<void> {
      await db.query(
        `insert into usage (day, calls, input, cached, output) values ($1, 1, $2, $3, $4)
         on conflict (day) do update set calls = usage.calls + 1, input = usage.input + excluded.input,
          cached = usage.cached + excluded.cached, output = usage.output + excluded.output`,
        [clock().toISOString().slice(0, 10), input, cached, output],
      );
    },

    /** The to-do list, after this change. What is there already, or already gone, is skipped, so a retry is safe. */
    todos: ({ add, remove }: z.output<typeof TodoChange> = { add: [], remove: [] }) =>
      locked(async (sql, now, state): Promise<Todo[]> => {
        if (!switches(state).todo) throw new HTTPException(403, { message: "To-dos are switched off in Helm." });
        const done = await sql.query<{ text: string }>("delete from todos where id = any($1::text[]) returning text", [remove]);
        const known = new Set((await readTodos(sql)).map(({ text }) => text.toLowerCase()));
        const added = add.filter((text) => !known.has(text.toLowerCase()) && known.add(text.toLowerCase()));
        if (added.length && known.size > TODOS_MAX) throw new HTTPException(422, { message: `The list would have more than ${TODOS_MAX} to-dos.` });
        for (const text of added) {
          // A short ID, because agents pay for every character
          await sql.query("insert into todos (id, text, created_at) values ($1, $2, $3)", [randomUUID().slice(0, 8), text, now.toISOString()]);
        }
        for (const [word, texts] of [["done", done.rows.map(({ text }) => text)], ["added", added]] as const) {
          if (texts.length) await writeLog(sql, now, { what: "todo", note: `${word}: ${texts.join(", ")}` });
        }
        return readTodos(sql);
      }),

    createCard: (input: z.output<typeof NewCard>) =>
      changing(async (sql, now, state) => {
        const draft = infoDraft(input);
        if (draft.dedupe_key) {
          const { rows } = await sql.query<Row>(
            `update cards set repeats = repeats + 1, text = $1, body = $2 where seq = (
              select max(seq) from cards where source = $3 and dedupe_key = $4
                and (status in ('queued', 'held') or created_at > $5))
             returning *`,
            [draft.text, draft.body, draft.source, draft.dedupe_key, new Date(now.getTime() - DEDUPE_MS).toISOString()],
          );
          if (rows[0]) {
            await writeLog(sql, now, { what: "repeated", card: rows[0] });
            return { card: toCard(rows[0]), created: false };
          }
        }
        return { card: await insert(sql, now, state, draft), created: true };
      }),

    createAsk: (input: z.output<typeof NewAsk>) =>
      changing(async (sql, now, state) => {
        const { question, body, idempotency_key, ...rest } = input;
        if (idempotency_key) {
          const { rows } = await sql.query<Row>("select * from cards where idempotency_key = $1", [idempotency_key]);
          if (rows[0]) return { card: toCard(rows[0]), created: false };
        }
        const draft: Draft = {
          ...rest,
          kind: "ask",
          text: question,
          original: question,
          body: body || null,
          dedupe_key: null,
          idempotency_key: idempotency_key ?? null,
        };
        return { card: await insert(sql, now, state, draft), created: true };
      }),

    list: (filter: z.output<typeof ListQuery>) =>
      locked(async (sql) => {
        if (filter.before) await find(sql, filter.before);
        const { rows } = await sql.query<Row>(
          `select * from cards where ($1::text is null or status = $1) and ($2::text is null or kind = $2)
            and ($3::text is null or seq < (select seq from cards where id = $3))
           order by seq desc limit $4`,
          [filter.status ?? null, filter.kind ?? null, filter.before ?? null, filter.limit],
        );
        return rows.map(toCard);
      }),

    answer: (id: string, option: number) =>
      changing(async (sql, now) => {
        const card = await find(sql, id);
        checkOption(card, option);
        if (!isOpen(card)) throw new HTTPException(409, { message: `This question is already ${card.status}.` });
        return setAnswer(sql, now, id, option, "web");
      }),

    dismiss: (id: string) =>
      changing(async (sql, now) => {
        const card = await find(sql, id);
        if (card.status === "answered" || card.status === "expired")
          throw new HTTPException(409, { message: `This card is already ${card.status}.` });
        if (card.status === "dismissed") return card;
        await sql.query("update cards set status = 'dismissed' where id = $1", [id]);
        await writeLog(sql, now, { what: "dismissed", card });
        return find(sql, id);
      }),

    /** `drill`: the web app plays the glasses. */
    event: (event: DeviceEvent, drill = false) =>
      changing(async (sql, now, state): Promise<EventReply> => {
        const { agents, todo } = switches(state);
        if (event.type === "message" && !agents && !todo)
          throw new HTTPException(403, { message: "Agents and to-dos are switched off in Helm." });
        if (!(await isNewEvent(sql, now, "event", event.event_id))) {
          const before = await firstReply<Partial<EventReply> | null>(sql, "event", event.event_id);
          return { ...before, ...(before?.todos && { todos: todoPages(await readTodos(sql)) }), applied: false };
        }
        const battery = "battery" in event ? (event.battery ?? null) : null;
        await sql.query("update state set last_seen_at = $1, battery = coalesce($2, battery) where id = 1", [
          now.toISOString(),
          battery,
        ]);
        if (event.type === "status") return { applied: true };
        if (event.type === "message") {
          const reply = { applied: true, ...(await hear(sql, now, state, event, drill)) };
          await keepReply(sql, "event", event.event_id, reply);
          return reply;
        }

        const card = await find(sql, event.card_id);
        if (event.type === "answer") checkOption(card, event.option);
        else if (event.type !== "delivered" && card.kind === "info")
          throw new HTTPException(422, { message: `Only a question can have a ${event.type} event.` });
        if (!isOpen(card)) return { applied: false };

        if (event.type === "answer") {
          await setAnswer(sql, now, card.id, event.option, "glasses", drill);
          return { applied: true };
        } else if (event.type === "delivered") {
          await sql.query(
            "update cards set status = 'delivered', delivered_at = coalesce(delivered_at, $2) where id = $1",
            [card.id, now.toISOString()],
          );
        } else {
          const why = event.type === "later" ? "put off on the glasses" : "not answered in time on the glasses";
          await sql.query("update cards set status = 'held', gate_reason = $2 where id = $1", [card.id, `held: ${why}`]);
        }
        await writeLog(sql, now, { what: event.type === "delivered" ? "shown" : event.type, card, drill });
        return { applied: true };
      }),

    glance: ({ event_id: eventId, seen }: { event_id: string; seen: string[] }, drill = false) =>
      changing(async (sql, now): Promise<Glance> => {
        if (!(await isNewEvent(sql, now, "glance", eventId))) return firstReply(sql, "glance", eventId);
        await sql.query("update state set last_seen_at = $1 where id = 1", [now.toISOString()]);
        const glance = await look(sql, now, seen);
        await keepReply(sql, "glance", eventId, glance);
        await writeLog(sql, now, {
          what: "looked",
          card: glance.kind === "card" ? glance.card : undefined,
          drill,
        });
        return glance;
      }),

    /** A press on the dark glasses. It only counts what waits: that stays waiting, and nothing is logged. */
    lookAtWatch: (reported?: number) =>
      locked(async (sql, now, state): Promise<Watch> => {
        const battery = reported ?? state.battery;
        await sql.query("update state set last_seen_at = $1, battery = $2 where id = 1", [now.toISOString(), battery]);
        const { rows } = await sql.query<{ questions: number; cards: number }>(
          `select count(*) filter (where kind = 'ask')::int as questions,
            count(*) filter (where kind = 'info')::int as cards
           from cards where status = 'held' or (kind = 'ask' and status = 'delivered')`,
        );
        const show = { ...WATCH_DEFAULT, ...state.watch };
        const { agents, todo } = switches(state);
        return { show, utc: Math.floor(now.getTime() / 1000), offset_min: offsetMinutes(show.timezone, now), ...rows[0], battery, talk: agents || todo, controls: controlsNow(state) };
      }),

    status: () =>
      locked(async (sql, now, state) => {
        const { rows } = await sql.query<{ queued: number; held: number; open_asks: number }>(
          `select count(*) filter (where status = 'queued')::int as queued,
            count(*) filter (where status = 'held')::int as held,
            count(*) filter (where kind = 'ask')::int as open_asks
           from cards where status in ('queued', 'held', 'delivered')`,
        );
        return {
          device: { last_seen_at: state.last_seen_at?.toISOString() ?? null, battery: state.battery },
          counts: rows[0],
          now_last_hour: await countLit(sql, now),
          features: switched(state),
          controls: controlsNow(state),
        };
      }),

    gate: async () => (await db.query<State>("select gate from state where id = 1")).rows[0].gate,

    setGate: (gate: GateSettings) =>
      locked(async (sql, now) => {
        await sql.query("update state set gate = $1 where id = 1", [JSON.stringify(gate)]);
        await writeLog(sql, now, { what: "gate" });
        return gate;
      }),

    watch: async () => ({ ...WATCH_DEFAULT, ...(await db.query<State>("select watch from state where id = 1")).rows[0].watch }), // a newer setting may be missing

    setWatch: (watch: WatchSettings) =>
      locked(async (sql, now) => {
        await sql.query("update state set watch = $1 where id = 1", [JSON.stringify(watch)]);
        await writeLog(sql, now, { what: "watch" });
        return watch;
      }),

    /** Pressing a switch that is already there changes nothing. It wakes agents that wait for a message. */
    setFeature: (feature: Feature, on: boolean) =>
      changing(async (sql, now, state): Promise<Features> => {
        if (feature === "helper" && on && !helperReady)
          throw new HTTPException(409, { message: "Helm's own agent needs a DeepSeek key in the server's settings first." });
        const before = switched(state);
        if (before[feature] === on) return before;
        const chosen = { ...state.features, [feature]: on };
        await sql.query("update state set features = $1 where id = 1", [JSON.stringify(chosen)]);
        await writeLog(sql, now, { what: "feature", note: `${feature} ${on ? "on" : "off"}` });
        return switched({ features: chosen });
      }),

    log: ({ limit, before }: z.output<typeof LogQuery>) =>
      locked(async (sql): Promise<LogEntry[]> => {
        const entries = await readLog(sql, limit, before ?? null);
        const ids = [...new Set(entries.map((entry) => entry.card_id))];
        const { rows } = await sql.query<Row>("select * from cards where id = any($1::text[])", [ids]);
        const cards = new Map(rows.map((row) => [row.id, toCard(row)]));
        return entries.map(({ card_id, at, ...entry }) => {
          const card = cards.get(card_id ?? "");
          const body = entry.what === "arrived" && card ? card.body : null;
          return { ...entry, at: at.toISOString(), card: card ? { ...card, body } : null };
        });
      }),

    addPhoto: ({ image, note }: z.output<typeof NewPhoto>) =>
      locked(async (sql, now): Promise<Omit<Photo, "image">> => {
        const id = randomUUID();
        await sql.query("insert into photos (id, image, note, created_at) values ($1, $2, $3, $4)", [
          id, image, note || null, now.toISOString(),
        ]);
        await sql.query("delete from photos where seq not in (select seq from photos order by seq desc limit $1)", [PHOTOS_KEPT]);
        await writeLog(sql, now, { what: "photo", photo: id, note: note || null });
        return { id, note: note || null, created_at: now.toISOString() };
      }),

    /** `null` = the newest one. */
    async photo(id: string | null): Promise<Photo> {
      const { rows } = await db.query<{ id: string; note: string | null; created_at: Date; image: Uint8Array }>(
        "select id, note, created_at, image from photos where $1::text is null or id = $1 order by seq desc limit 1",
        [id],
      );
      if (!rows[0]) throw new HTTPException(404, { message: id ? "There is no such photo." : "There are no photos." });
      const { created_at, image, ...rest } = rows[0];
      return { ...rest, created_at: created_at.toISOString(), image: Buffer.from(image).toString("base64") };
    },

    async deletePhoto(id: string) {
      const { rows } = await db.query("delete from photos where id = $1 returning id", [id]);
      if (!rows[0]) throw new HTTPException(404, { message: "There is no such photo." });
    },

    async hooks() {
      const { rows } = await db.query<Omit<Hook, "secret_hash">>(
        "select id, name, template, created_at, last_used_at from hooks order by created_at desc, id",
      );
      return rows;
    },

    async createHook({ name, template }: z.output<typeof NewHook>) {
      const id = randomUUID();
      const secret = randomBytes(32).toString("base64url");
      const { rows } = await db.query<Omit<Hook, "secret_hash">>(
        `insert into hooks (id, name, template, secret_hash, created_at) values ($1, $2, $3, $4, $5)
         returning id, name, template, created_at, last_used_at`,
        [id, name, template ?? null, sha256(secret), clock().toISOString()],
      );
      return { ...rows[0], path: `/hooks/${id}/${secret}` };
    },

    async deleteHook(id: string) {
      const { rows } = await db.query("delete from hooks where id = $1 returning id", [id]);
      if (!rows[0]) throw new HTTPException(404, { message: "There is no such webhook." });
    },

    /** `secret` is null only for a drill, which the API token allows. */
    async findHook(id: string, secret: string | null): Promise<Hook> {
      const { rows } = await db.query<Hook>("select * from hooks where id = $1", [id]);
      if (!rows[0] || (secret !== null && !sameHash(sha256(secret), rows[0].secret_hash)))
        throw new HTTPException(404, { message: "There is no such webhook." });
      return rows[0];
    },

    hookCard: (hook: Hook, payload: unknown, drill = false) =>
      changing(async (sql, now, state) => {
        if (!switches(state).webhooks) throw new HTTPException(403, { message: "Webhooks are switched off in Helm." });
        await sql.query("update hooks set last_used_at = $2 where id = $1", [hook.id, now.toISOString()]);
        return insert(sql, now, state, infoDraft({ text: hookText(hook, payload), source: hook.name, urgency: "normal" }), drill);
      }),
  };
}

/** Does what the wearer said, and returns what the glasses show for it. */
async function hear(sql: Sql, now: Date, state: State, event: DeviceEvent & { type: "message" }, drill: boolean): Promise<Omit<EventReply, "applied">> {
  const on = switches(state);
  const said = command(event.text);
  const text = said.to === "agents" ? said.text : event.text; // without the wake word
  const to = event.card_id || event.todo_ids ? "agents" : said.to;
  const card = event.card_id ? await find(sql, event.card_id) : undefined;
  const log = (what: LogEntry["what"], note = event.text) => writeLog(sql, now, { what, card, note, drill });

  if (to === "todo" && on.todo) {
    await log("command");
    return { todos: todoPages(await readTodos(sql)) };
  }
  if (to === "agents" && on.agents) {
    await sql.query("insert into messages (id, text, card_id, todo_ids, created_at) values ($1, $2, $3, $4, $5)", [
      randomUUID(), text, card?.id ?? null, event.todo_ids ?? null, now.toISOString(),
    ]);
    await log("said", text);
    return {};
  }
  await log("unheard");
  const show = to === "todo" ? "To-dos are off" : to === "agents" ? "Agents are off" : hint(on);
  return { show: wrap(show).join("\n") };
}

const hint = ({ agents, todo }: Features) => (!agents ? 'Say "todo"' : `Say "${WAKE_WORD}" first${todo ? ', or "todo"' : ""}`);

/** Marks the oldest unread message as read and returns it, with the card or list as it is now. */
async function takeMessage(sql: Sql, now: Date, on: Features, since = new Date(0)): Promise<Message | null> {
  const { rows } = await sql.query<{ id: string; text: string; card_id: string | null; todo_ids: string[] | null; created_at: Date }>(
    "update messages set read_at = $1 where seq = (select min(seq) from messages where read_at is null and created_at >= $2) returning *",
    [now.toISOString(), since.toISOString()],
  );
  if (!rows[0]) return null;
  const { card_id, todo_ids, created_at, id, text } = rows[0];
  const card = card_id && (await find(sql, card_id));
  const reply_to = card ? { id: card.id, kind: card.kind, text: card.text, body: card.body, source: card.source } : null;
  const list = todo_ids && on.todo ? await readTodos(sql) : null;
  const todo = list && { list, on: list.map((item) => item.id).filter((item) => todo_ids!.includes(item)) };
  return { id, text, created_at: created_at.toISOString(), reply_to, todo };
}

async function readTodos(sql: Sql): Promise<Todo[]> {
  const { rows } = await sql.query<Omit<Todo, "created_at"> & { created_at: Date }>("select id, text, created_at from todos order by seq");
  return rows.map((row) => ({ ...row, created_at: row.created_at.toISOString() }));
}

function infoDraft(input: z.output<typeof NewCard>): Draft {
  const { text, cut } = cardText(input.text);
  // Nothing is lost silently: text that was cut goes above the caller's own details
  const details = [cut ? input.text : null, input.body].filter(Boolean).join("\n\n");
  return {
    kind: "info",
    text,
    original: input.text,
    body: details || null,
    source: input.source,
    urgency: input.urgency,
    options: [],
    confirm: false,
    ttl_s: input.ttl_s ?? null,
    dedupe_key: input.dedupe_key ?? null,
    idempotency_key: null,
  };
}

/** The next one that waits: open questions the wearer has not just `seen`, oldest first, then held
 *  cards, high urgency first, then newest. A card is used up by it, a question only by its answer. */
async function look(sql: Sql, now: Date, seen: string[]): Promise<Glance> {
  const { rows } = await sql.query<Row>(
    `select * from cards
     where (kind = 'ask' and status in ('held', 'delivered') and not id = any($1)) or (kind = 'info' and status = 'held')
     order by kind = 'ask' desc, case when kind = 'ask' then seq end, urgency = 'high' desc, seq desc limit 1`,
    [seen],
  );
  if (!rows[0]) return { kind: "empty" };
  const card = toCard(rows[0]);
  if (card.kind === "ask") return { kind: "card", card };
  const used = await sql.query<Row>("update cards set status = 'delivered', delivered_at = $2 where id = $1 returning *", [
    card.id,
    now.toISOString(),
  ]);
  return { kind: "card", card: toCard(used.rows[0]) };
}

async function find(sql: Sql, id: string): Promise<Card> {
  const { rows } = await sql.query<Row>("select * from cards where id = $1", [id]);
  if (!rows[0]) throw new HTTPException(404, { message: "There is no such card." });
  return toCard(rows[0]);
}

async function setAnswer(sql: Sql, now: Date, id: string, option: number, via: "glasses" | "web", drill = false): Promise<Card> {
  const { rows } = await sql.query<Row>(
    "update cards set status = 'answered', answer = $2, answered_via = $3, answered_at = $4 where id = $1 returning *",
    [id, option, via, now.toISOString()],
  );
  const card = toCard(rows[0]);
  await writeLog(sql, now, { what: "answered", card, note: card.options[option], drill });
  return card;
}

function checkOption(card: Card, option: number): void {
  if (card.kind === "info") throw new HTTPException(422, { message: "Only a question can be answered." });
  if (option >= card.options.length)
    throw new HTTPException(422, { message: `option must be from 0 to ${card.options.length - 1}.` });
}

/** How many cards the gate let through in the last hour, whatever happened to them since. */
async function countLit(sql: Sql, now: Date): Promise<number> {
  const { rows } = await sql.query<{ n: number }>("select count(*)::int as n from cards where lit and created_at > $1", [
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

function toCard(row: Row): Card {
  const iso = (date: Date | null) => date?.toISOString() ?? null;
  return {
    id: row.id,
    kind: row.kind,
    text: row.text,
    body: row.body,
    source: row.source,
    urgency: row.urgency,
    options: row.options,
    confirm: row.confirm,
    status: row.status,
    gate_reason: row.gate_reason,
    answer: row.answer,
    answered_via: row.answered_via,
    repeats: row.repeats,
    created_at: row.created_at.toISOString(),
    delivered_at: iso(row.delivered_at),
    answered_at: iso(row.answered_at),
    expires_at: iso(row.expires_at),
  };
}
