// Checks for everything that comes in from outside.
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { CARD_PAGES, type Controls, FEATURES, INPUTS, MOVES, controlsProblem, type Feature, OPTION_MAX, PHOTO_MAX_BYTES, REMOTE_MOVES, TODO_COLS, TODO_LINES, TODO_MAX, WORDS_MAX, pagesOf, wrap } from "../../shared/contract.ts";
import { tidy } from "./text.ts";

const name = z.string().trim().min(1).max(100);
const key = z.string().min(1).max(200);
const urgency = z.enum(["low", "normal", "high"]);
const QUESTION_TTL_S = 3600;
const seconds = z.int().min(1).max(365 * 24 * 3600);
const shown = z.string().refine((text) => tidy(text) !== "", "must not be empty");

const CONTEXT_MAX = 4000; // characters of JSON

/** Without options a card to read, with options a question. */
export const NewCard = z
  .object({
    text: shown,
    source: name,
    body: z.string().nullish(),
    options: z
      .array(shown.transform((text) => tidy(text).replaceAll("\n", " ")).refine((o) => o.length <= OPTION_MAX, `must be at most ${OPTION_MAX} characters`))
      .max(3, "must have at most 3 choices")
      .refine((options) => new Set(options).size === options.length, "must all be different")
      .default([]),
    confirm: z.boolean().default(false),
    context: z.unknown().optional().refine((context) => (JSON.stringify(context) ?? "").length <= CONTEXT_MAX, `must be at most ${CONTEXT_MAX} characters of JSON`),
    urgency: urgency.default("normal"),
    ttl_s: seconds.nullish(),
    dedupe_key: key.nullish(),
    idempotency_key: key.nullish(),
  })
  .superRefine(({ text, options, confirm, dedupe_key }, context) => {
    const problem = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
    if (options.length) {
      if (pagesOf({ text: tidy(text), pages: null, options }).length > CARD_PAGES) problem("text", `needs more than ${CARD_PAGES} pages on the glasses, make it shorter`);
      if (dedupe_key) problem("dedupe_key", "is for cards without options");
    } else if (confirm) problem("confirm", "is for cards with options");
  })
  .transform((card) => (card.options.length ? { ...card, text: tidy(card.text), ttl_s: card.ttl_s ?? QUESTION_TTL_S } : card));

export const TodoChange = z.object({
  add: z
    .array(
      shown
        .transform((text) => tidy(text).replaceAll("\n", " "))
        .refine((text) => text.length <= TODO_MAX, `must be at most ${TODO_MAX} characters`)
        .refine((text) => wrap(text, TODO_COLS).length <= TODO_LINES, `needs more than ${TODO_LINES} lines on the glasses, make it shorter`),
    )
    .default([]),
  remove: z.array(key).default([]),
});

export const Answer = z.object({ option: z.int().min(0) });

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be a time such as "22:00"');

const timezone = z.string().refine(isTimezone, "must be a name such as Europe/London");

// Strict, because a misspelt condition would otherwise make a rule match every card.
export const Gate = z.strictObject({
  rules: z
    .array(
      z.strictObject({
        source: name.optional(),
        urgency: urgency.optional(),
        contains: z.string().min(1).max(200).optional(),
        action: z.enum(["now", "hold", "drop"]),
      }),
    )
    .max(200),
  quiet: z
    .strictObject({ start: clock, end: clock, timezone })
    .refine((quiet) => quiet.start !== quiet.end, "must start and end at different times")
    .nullable(),
  max_now_per_hour: z.int().min(0).max(1000),
});

const controls = z
  .strictObject(Object.fromEntries(INPUTS.map((input) => [input, z.enum(MOVES)])) as Record<keyof Controls, z.ZodEnum<{ [M in (typeof MOVES)[number]]: M }>>)
  .superRefine((chosen, context) => {
    const problem = controlsProblem(chosen);
    if (problem) context.addIssue({ code: "custom", message: problem });
  });
export const InfoBarInput = z
  .strictObject({ time: z.boolean(), hours24: z.boolean(), battery: z.boolean(), waiting: z.boolean(), chime: z.boolean(), timezone, controls })
  .refine((show) => show.time || show.battery || show.waiting, "must show at least one thing");

const features = Object.keys(FEATURES) as [Feature, ...Feature[]];
export const Switch = z.strictObject({ feature: z.enum(features), on: z.boolean() });

function isTimezone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const NewHook = z.object({ name, template: z.string().trim().min(1).max(1000).nullish() });

const battery = z.int().min(0).max(100);
export const Event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("delivered"), event_id: key, card_id: key, battery: battery.optional() }),
  z.object({ type: z.literal("timeout"), event_id: key, card_id: key }),
  z.object({ type: z.literal("later"), event_id: key, card_id: key }),
  z.object({ type: z.literal("answer"), event_id: key, card_id: key, option: z.int().min(0) }),
  z.object({ type: z.literal("said"), event_id: key, card_id: key.optional(), page: z.int().min(0).optional(), text: z.string().trim().min(1).max(WORDS_MAX) }),
  z.object({ type: z.literal("status"), event_id: key, battery }),
]);

export const GlanceRequest = z.object({ event_id: key, seen: z.array(z.string().max(100)).max(100).default([]) });
export const InfoBarRequest = z.object({ battery: battery.optional() });

export const NewPhoto = z.object({
  image: z
    .base64()
    .transform((text) => Buffer.from(text, "base64"))
    .refine((bytes) => bytes.length <= PHOTO_MAX_BYTES, `must be at most ${PHOTO_MAX_BYTES / 1000} KB`)
    .refine((bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])), "must be a JPEG"),
  note: z.string().trim().max(500).nullish(),
});

const wait = z.coerce.number().int().min(0).max(25).default(0);
export const WaitQuery = z.object({ wait });
export const RemoteQuery = z.object({ wait, after: z.coerce.number().int().min(0).default(0) });
export const RemoteMove = z.enum(REMOTE_MOVES);
/** Dictation has no limit of its own, so what is too long is cut. */
export const Words = z.object({ text: z.string().transform((text) => text.trim().slice(0, WORDS_MAX)) });
export const ResponseQuery = z.object({ wait, source: name });
export const ListQuery = z.object({
  status: z.enum(["queued", "held", "delivered", "answered", "dismissed", "expired", "dropped"]).optional(),
  questions: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.uuid().optional(),
});

export const LogQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().regex(/^\d{1,18}$/, "must be the id of a log entry").optional(),
});

/** The glasses and other programs can't take NUL characters or half emoji, so take them out where text comes in. */
export const storable = (text: string) => text.replaceAll("\0", "").toWellFormed();

/** 400 when the body is not JSON. */
export async function readJson(c: Context): Promise<unknown> {
  const raw = await c.req.text();
  try {
    return JSON.parse(raw, (_, v) => (typeof v === "string" ? storable(v) : v));
  } catch {
    throw new HTTPException(400, { message: "The body must be JSON." });
  }
}

/** 422 when the body is JSON but not what the route needs. */
export const readBody = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.output<T>> =>
  check(schema, await readJson(c), 422);

export const readQuery = <T extends z.ZodType>(c: Context, schema: T): z.output<T> => {
  // An empty value, as in `?status=`, means not given.
  const given = Object.entries(c.req.query()).filter(([, value]) => value !== "");
  return check(schema, Object.fromEntries(given), 400);
};

export function check<T extends z.ZodType>(schema: T, value: unknown, status: 400 | 422): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const where = issue.path.length ? issue.path.join(".") : "The request";
  throw new HTTPException(status, { message: `${where}: ${issue.message}.` });
}
