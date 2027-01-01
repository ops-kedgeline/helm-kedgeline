import assert from "node:assert/strict";
import { test } from "node:test";
import { CARD_LINES, wrap } from "../../shared/contract.ts";
import { createApp } from "../src/app.ts";
import type { Db } from "../src/db.ts";
import { API, DEVICE, MINUTE, SECOND, setup, WEB } from "./helper.ts";

test("card text is made to fit, and the full text is kept", async () => {
  const t = await setup();
  const short = await t.card({ text: "  Caf\u00e9   is open \n\n now " });
  assert.deepEqual([short.text, short.body], ["Cafe is open\nnow", null]);

  const long = "one two three four five six seven eight nine ten ".repeat(26).trim();
  const cut = await t.card({ text: long });
  assert.equal(wrap(cut.text).length, CARD_LINES);
  assert.match(cut.text, /\.\.$/);
  assert.equal(cut.body, long);
  assert.equal((await t.card({ text: long, body: "mine" })).body, `${long}\n\nmine`);
  assert.equal((await t.card({ text: "Hi", body: "mine" })).body, "mine");
  assert.equal((await t.card({ text: "nul \0 and half \ud83d emoji" })).text, "nul and half ? emoji");
});

test("bad input gets a plain error", async () => {
  const t = await setup();
  const tooBig = await t.api("POST", "/v1/cards", { text: "x", source: "s", body: "x".repeat(257 * 1024) });
  assert.equal(tooBig.status, 413);
  assert.equal(typeof tooBig.body.error, "string");

  const headers = { authorization: `Bearer ${API}` };
  const notJson = await t.app.request("/v1/cards", { method: "POST", headers, body: "{nope" });
  assert.equal(notJson.status, 400);
  assert.deepEqual(await notJson.json(), { error: "The body must be JSON." });

  assert.equal((await t.api("POST", "/v1/cards", { text: " \n ", source: "s" })).status, 422);
  assert.equal((await t.api("POST", "/v1/cards", { text: "x" })).status, 422);
  const ask = (fields: object) =>
    t.api("POST", "/v1/cards", { text: "Ok?", options: ["Yes", "No"], source: "s", ...fields });
  for (const bad of [
    { text: "This question is far too long for the glasses. ".repeat(40) },
    { options: ["Yes", 5] },
    { options: [], confirm: true },
    { dedupe_key: "k" },
    { context: "x".repeat(4000) },
    { options: ["1", "2", "3", "4"] },
    { options: ["Yes", "Yes"] },
    { options: ["Yes", " "] },
    { options: ["Yes", "nineteen characters"] },
  ])
    assert.equal((await ask(bad)).status, 422, JSON.stringify(bad));
  assert.equal((await ask({ options: ["Yes", "18 characters fit."] })).status, 201);
  assert.equal((await ask({ text: "A long question is read page by page. ".repeat(24) })).status, 201);
  assert.equal((await ask({ options: ["OK"] })).status, 201, "one option is enough, such as OK");

  assert.equal((await t.api("GET", "/v1/cards?limit=lots")).status, 400);
  assert.equal((await t.api("GET", "/v1/cards/nope")).status, 404);
  assert.equal((await t.api("GET", "/v1/cards/%00")).status, 404);
  assert.equal((await t.api("GET", `/v1/cards/${crypto.randomUUID()}`)).status, 404);
  assert.deepEqual((await t.api("GET", "/v1/nothing")).body, { error: "There is nothing at this address." });
});

test("cards are listed newest first, with filters and pages", async () => {
  const t = await setup();
  const ids = [];
  for (let i = 0; i < 5; i++) ids.unshift((await t.card({ text: `n${i}` })).id);
  const ask = await t.ask();
  const list = async (query: string) =>
    (await t.api("GET", `/v1/cards${query}`)).body.cards.map((c: { id: string }) => c.id);
  assert.deepEqual(await list(""), [ask.id, ...ids]);
  assert.deepEqual(await list("?questions=true"), [ask.id]);
  assert.deepEqual(await list("?questions=false&limit=1"), ids.slice(0, 1));
  assert.equal((await t.api("GET", "/v1/cards?questions=maybe")).status, 400);
  assert.deepEqual(await list("?status=held&limit=2"), ids.slice(0, 2));
  assert.deepEqual(await list(`?status=held&limit=2&before=${ids[1]}`), ids.slice(2, 4));
  assert.equal((await t.api("GET", `/v1/cards?before=${crypto.randomUUID()}`)).status, 404);
});

test("the same idempotency key makes one question", async () => {
  const t = await setup();
  const post = () =>
    t.api("POST", "/v1/cards", { text: "Go?", options: ["Yes", "No"], source: "s", idempotency_key: "k" });
  const results = await Promise.all(Array.from({ length: 10 }, post));
  assert.equal(new Set(results.map((r) => r.body.id)).size, 1);
  assert.deepEqual(results.map((r) => r.status).sort(), [...Array(9).fill(200), 201]);
});

test("the first answer wins, from any side", async () => {
  const t = await setup();
  const ask = await t.ask();
  const results = await Promise.all(
    Array.from({ length: 20 }, async (_, i) =>
      i % 2
        ? (await t.event({ type: "answer", card_id: ask.id, option: 1 })).body.applied
        : (await t.api("POST", `/v1/cards/${ask.id}/answer`, { option: 0 })).status === 200,
    ),
  );
  assert.equal(results.filter(Boolean).length, 1);
  const winner = results.indexOf(true) % 2 ? [1, "glasses"] : [0, "web"];
  const card = await t.read(ask.id);
  assert.deepEqual([card.status, card.answer, card.answered_via], ["answered", ...winner]);
});

test("answers and dismissals that make no sense are refused", async () => {
  const t = await setup();
  const ask = await t.ask();
  const answer = (id: string, option: unknown) => t.api("POST", `/v1/cards/${id}/answer`, { option });
  assert.equal((await answer(ask.id, 2)).status, 422);
  assert.equal((await answer((await t.card()).id, 0)).status, 422);
  assert.equal((await t.api("POST", `/v1/cards/${ask.id}/dismiss`)).body.status, "dismissed");
  assert.equal((await answer(ask.id, 0)).status, 409);
  const answered = await t.ask();
  await answer(answered.id, 0);
  assert.equal((await t.api("POST", `/v1/cards/${answered.id}/dismiss`)).status, 409);
});

test("cards expire when read, but delivered info stays delivered", async () => {
  const t = await setup();
  const info = await t.card({ ttl_s: 60, urgency: "high" });
  const seen = await t.card({ ttl_s: 60, urgency: "high" });
  const ask = await t.ask({ ttl_s: 60 });
  await t.event({ type: "delivered", card_id: seen.id });
  await t.event({ type: "delivered", card_id: ask.id });
  t.pass(59 * SECOND);
  assert.equal((await t.read(ask.id)).status, "delivered");
  t.pass(SECOND);
  assert.equal(await t.next(), undefined);
  assert.equal((await t.read(info.id)).status, "expired");
  assert.equal((await t.read(seen.id)).status, "delivered");
  assert.equal((await t.read(ask.id)).status, "expired");
  assert.equal((await t.api("POST", `/v1/cards/${ask.id}/answer`, { option: 0 })).status, 409);
  assert.equal((await t.api("POST", `/v1/cards/${ask.id}/dismiss`)).status, 409);
  assert.equal((await t.event({ type: "answer", card_id: ask.id, option: 0 })).body.applied, false);
  const usual = await t.ask();
  assert.equal(Date.parse(usual.expires_at!) - Date.parse(usual.created_at), 60 * MINUTE);
});

test("each token opens only its own routes", async () => {
  const t = await setup();
  const status = async (path: string, token?: string) =>
    (await t.app.request(path, { headers: token ? { authorization: `Bearer ${token}` } : {} })).status;
  assert.equal(await status("/healthz"), 200);
  assert.deepEqual(await (await t.app.request("/healthz")).json(), { ok: true, checked: "health" });
  for (const path of ["/v1/cards", "/v1/gate", "/v1/hooks", "/v1/status"]) {
    assert.equal(await status(path, API), 200, path);
    for (const wrong of [DEVICE, "nope", undefined]) assert.equal(await status(path, wrong), 401, path);
  }
  assert.equal(await status("/v1/device/next", DEVICE), 204);
  for (const wrong of [API, "nope", undefined]) assert.equal(await status("/v1/device/next", wrong), 401);
  assert.equal(await status("/v1/device/nothing", API), 401);
  assert.equal(await status("/v1/device/nothing", DEVICE), 404);
});

test("only the web app's origin gets CORS headers, on errors too", async () => {
  const t = await setup();
  const allowed = async (origin: string, method = "GET") => {
    const response = await t.app.request("/v1/status", { method, headers: { origin } });
    return [response.status, response.headers.get("access-control-allow-origin")];
  };
  assert.deepEqual(await allowed(WEB, "OPTIONS"), [204, WEB]);
  assert.deepEqual(await allowed(WEB), [401, WEB]);
  assert.deepEqual(await allowed("https://evil.example"), [401, null]);
});

test("webhooks: secrets, templates and fallbacks", async () => {
  const t = await setup();
  const create = async (fields: object) => (await t.api("POST", "/v1/hooks", fields)).body;
  const send = async (path: string, body: string) => {
    const response = await t.app.request(path, { method: "POST", body });
    return { status: response.status, body: (await response.json()) as { id: string; status: string } };
  };
  const textOf = async (path: string, payload: unknown) =>
    (await t.read((await send(path, JSON.stringify(payload))).body.id)).text;

  const hook = await create({ name: "github", template: "{{repository.name}}: {{ action }}{{no.such}}" });
  assert.match(hook.path, new RegExp(`^/hooks/${hook.id}/[\\w-]{43}$`));
  assert.equal(await textOf(hook.path, { action: "opened", repository: { name: "sloop" } }), "sloop: opened");
  assert.equal(await textOf(hook.path, { repository: "gone" }), ":");

  const plain = await create({ name: "ci" });
  assert.equal(await textOf(plain.path, { title: "T", message: "M" }), "M");
  assert.equal(await textOf(plain.path, { text: "", subject: "S" }), "S");
  for (const odd of [{ a: 1 }, [1], null, "hi", 3]) assert.equal(await textOf(plain.path, odd), "ci: new event");
  const proto = await create({ name: "p", template: "{{constructor.name}}{{__proto__}}" });
  assert.equal(await textOf(proto.path, {}), "p: new event");

  const sent = await send(plain.path, '{"text": "hi", "options": ["a", "b"], "urgency": "high"}');
  assert.deepEqual([sent.status, sent.body.status], [202, "held"]);
  const card = await t.read(sent.body.id);
  assert.deepEqual([card.module, card.options, card.source, card.urgency], ["webhooks", [], "ci", "normal"]);

  const secret = plain.path.split("/")[3];
  for (const path of [`/hooks/${plain.id}/wrong`, `/hooks/${hook.id}/${secret}`, `/hooks/nope/${secret}`])
    assert.equal((await send(path, "{}")).status, 404);
  assert.equal((await send(plain.path, "not json")).status, 400);
  assert.equal((await send(plain.path, JSON.stringify("x".repeat(256 * 1024)))).status, 413);

  const listed = (await t.api("GET", "/v1/hooks")).body;
  assert.equal(listed.hooks.length, 3);
  assert.deepEqual(Object.keys(listed.hooks[0]).sort(), ["created_at", "id", "last_used_at", "name", "template"]);
  assert.ok(!JSON.stringify(listed).includes(secret));
  assert.ok(!JSON.stringify((await t.db.query("select * from hooks")).rows).includes(secret));

  assert.equal((await t.api("DELETE", `/v1/hooks/${plain.id}`)).status, 204);
  assert.equal((await t.api("DELETE", `/v1/hooks/${plain.id}`)).status, 404);
  assert.equal((await send(plain.path, "{}")).status, 404);
});

test("work that fails halfway leaves nothing behind", async () => {
  const { db } = await setup();
  const add = "insert into hooks (id, name, secret_hash, created_at) values ($1, 'x', 'y', '2026-01-15T12:00:00.000Z')";
  await assert.rejects(db.transaction(async (sql) => {
    await sql.query(add, ["half"]);
    await sql.query("select nothing from nowhere");
  }));
  assert.equal(await db.transaction(async (sql) => (await sql.query("select 1 from hooks")).rows.length), 0);
});

test("trouble in the database gives a plain error, and the log keeps no secret", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const broken = async () => { throw new Error("the database is away"); };
  const app = createApp({ db: { query: broken, transaction: broken, close: broken } as unknown as Db, config: { apiToken: API, deviceToken: DEVICE, webOrigins: [WEB] }, clock: () => new Date() });
  const response = await app.request(`/hooks/${crypto.randomUUID()}/a-very-secret-part`, { method: "POST", body: "{}" });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "Something went wrong on the server." });
  const logged = log.mock.calls.flatMap((call) => call.arguments).join(" ");
  assert.match(logged, /the database is away/);
  assert.doesNotMatch(logged, /secret/);
  assert.equal((await app.request("/nowhere")).status, 404);
});
