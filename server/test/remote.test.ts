import assert from "node:assert/strict";
import { test } from "node:test";
import type { RemotePress } from "../../shared/contract.ts";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/app.ts";
import { API, DEVICE, SECOND, setup } from "./helper.ts";

type T = Awaited<ReturnType<typeof setup>>;
const NEXT = "/v1/remote/next";
const press = (t: T) => t.remote("POST", NEXT);
const heard = async (t: T, after = 0, wait = 0): Promise<RemotePress | null> => (await t.api("GET", `/v1/device/remote?after=${after}&wait=${wait}`)).body.press;
const on = async () => {
  const t = await setup();
  await t.flip("remote", true);
  return t;
};

test("a press reaches the glasses that wait for it, once", async () => {
  const t = await on();
  const waiting = heard(t, 0, 20);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(await press(t), { status: 200, body: { ok: true, pressed: "next" } });
  const first = await waiting;
  assert.equal(first!.move, "next");
  assert.equal(await heard(t, first!.id), null);
});

test("presses between two requests are kept in order, for a moment", async () => {
  const t = await on();
  await heard(t);
  await press(t);
  await press(t);
  const first = (await heard(t))!;
  const second = (await heard(t, first.id))!;
  assert.ok(second.id > first.id);
  assert.equal(await heard(t, second.id), null);
  t.pass(5 * SECOND + 10);
  assert.equal(await heard(t), null, "nothing lights up out of the blue");
});

test("is refused when no glasses listen, and is not kept for later", async () => {
  const t = await on();
  const { status, body } = await press(t);
  assert.equal(status, 409);
  assert.match(body.error, /No glasses are listening/);
  assert.equal(await heard(t), null);
  t.pass(6 * SECOND); // they were taken off
  assert.equal((await press(t)).status, 409);
});

test("does nothing while it is switched off, which it is at first", async () => {
  const t = await setup();
  await heard(t);
  const { status, body } = await press(t);
  assert.deepEqual([status, body.error], [403, "The watch remote is switched off in Helm."]);
  assert.equal(await heard(t), null);
});

test("passes on every button, and the words with speak", async () => {
  const t = await on();
  let last = await heard(t);
  const passed = async (move: string, body?: object) => {
    const { status, body: answer } = await t.remote("POST", `/v1/remote/${move}`, body);
    assert.deepEqual([status, answer], [200, { ok: true, pressed: move }]);
    last = await heard(t, last?.id);
    const { id, ...press } = last!;
    return press;
  };
  for (const move of ["next", "back", "choose", "listen"]) assert.deepEqual(await passed(move, { text: "not for this one" }), { move });
  assert.deepEqual(await passed("speak", { text: " Ship it\n" }), { move: "speak", text: "Ship it" });
  assert.deepEqual(await passed("speak", { text: "" }), { move: "speak", text: "" }, "nothing was said");
  assert.equal((await passed("speak", { text: "a".repeat(2_000) })).text!.length, 500);
});

test("refuses a button that is not there, and speak without words", async () => {
  const t = await on();
  await heard(t);
  assert.equal((await t.remote("POST", "/v1/remote/fire")).status, 404);
  assert.equal((await t.remote("POST", "/v1/remote/speak", {})).status, 422);
  assert.equal((await t.remote("POST", "/v1/remote/speak", { text: 5 })).status, 422);
  assert.equal(await heard(t), null);
});

test("its key opens nothing else, and no other key opens it", async () => {
  const t = await on();
  for (const [method, path] of [["GET", "/v1/status"], ["GET", "/v1/cards"], ["POST", "/v1/cards"], ["GET", "/v1/device/remote"], ["PUT", "/v1/features"], ["GET", "/v1/device/next"], ["GET", NEXT]])
    assert.equal((await t.remote(method, path, method === "GET" ? undefined : {})).status, 401, `${method} ${path}`);
  for (const other of [t.api, t.device]) assert.equal((await other("POST", NEXT)).status, 401);
  assert.equal((await t.app.request(NEXT, { method: "POST" })).status, 401);
});

test("without a key in the settings there is no remote, and the switch says why", async () => {
  const t = await setup();
  const app = createApp({ db: t.db, config: { apiToken: API, deviceToken: DEVICE, webOrigins: [] }, clock: () => new Date() });
  const call = (method: string, path: string, token: string, body?: object) =>
    app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  for (const token of ["", "undefined", "remote-token"]) assert.equal((await call("POST", NEXT, token)).status, 401);
  const flipped = await call("PUT", "/v1/features", API, { feature: "remote", on: true });
  assert.equal(flipped.status, 409);
  assert.match(((await flipped.json()) as { error: string }).error, /REMOTE_TOKEN/);
});

test("the key is optional, and must be one of its own", () => {
  const tokens = { API_TOKEN: "a", DEVICE_TOKEN: "b" };
  assert.equal(loadConfig(tokens).remoteToken, undefined);
  assert.equal(loadConfig({ ...tokens, REMOTE_TOKEN: " " }).remoteToken, undefined);
  assert.equal(loadConfig({ ...tokens, REMOTE_TOKEN: "c\n" }).remoteToken, "c");
  for (const same of ["a", "b"]) assert.throws(() => loadConfig({ ...tokens, REMOTE_TOKEN: same }), /REMOTE_TOKEN must differ/);
});
