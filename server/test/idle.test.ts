import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { offWhenUnused } from "../src/idle.ts";
import { API, DEVICE, setup, WEB } from "./helper.ts";

test("turns off after the last use, not after the first", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let off = 0;
  const idle = offWhenUnused(5, () => off++);
  t.mock.timers.tick(4 * 60_000);
  assert.equal(idle.secondsLeft(), 60);
  idle.used();
  assert.equal(idle.secondsLeft(), 300);
  t.mock.timers.tick(5 * 60_000 - 1);
  assert.equal(off, 0);
  t.mock.timers.tick(1);
  assert.equal(off, 1);
});

test("only a report from the web app counts as use, not its refreshing", async () => {
  const { db } = await setup();
  let uses = 0;
  const app = createApp({
    db,
    config: { apiToken: API, deviceToken: DEVICE, webOrigins: [WEB] },
    clock: () => new Date(),
    idle: { used: () => uses++, secondsLeft: () => 299 },
  });
  const send = (method: string, path: string, token: string) =>
    app.request(path, { method, headers: { authorization: `Bearer ${token}`, origin: WEB } });
  const status = (await (await send("GET", "/v1/status", API)).json()) as { off_in_s: number };
  assert.equal(status.off_in_s, 299);
  await send("GET", "/v1/cards", API);
  await send("GET", "/v1/device/next", DEVICE);
  assert.equal((await send("POST", "/v1/active", "wrong")).status, 401);
  assert.equal((await send("POST", "/v1/active", DEVICE)).status, 401);
  assert.equal(uses, 0);
  assert.deepEqual(await (await send("POST", "/v1/active", API)).json(), { off_in_s: 299 });
  assert.equal(uses, 1);
});

test("is off by default and refuses nonsense", () => {
  const tokens = { API_TOKEN: "a", DEVICE_TOKEN: "b" };
  assert.equal(loadConfig(tokens).idleOffMinutes, undefined);
  assert.equal(loadConfig({ ...tokens, HELM_IDLE_OFF_MIN: "5" }).idleOffMinutes, 5);
  assert.equal(loadConfig(tokens).deepseekKey, undefined);
  assert.equal(loadConfig({ ...tokens, DEEPSEEK_API_KEY: "" }).deepseekKey, undefined);
  assert.equal(loadConfig({ ...tokens, DEEPSEEK_API_KEY: " key\n" }).deepseekKey, "key");
  assert.throws(() => loadConfig({ ...tokens, DEEPSEEK_API_KEY: "se\ncret" }), (error: Error) => /DEEPSEEK_API_KEY/.test(error.message) && !error.message.includes("cret"));
  assert.equal(loadConfig({ ...tokens, ICLOUD_ACCOUNT: "", ICLOUD_PASSWORD: "" }).icloud, undefined);
  assert.deepEqual(loadConfig({ ...tokens, ICLOUD_ACCOUNT: "me@example.com ", ICLOUD_PASSWORD: "abcd-efgh\n" }).icloud, { user: "me@example.com", password: "abcd-efgh" });
  assert.throws(() => loadConfig({ ...tokens, ICLOUD_PASSWORD: "abcd-efgh" }), (error: Error) => /ICLOUD_ACCOUNT/.test(error.message) && !error.message.includes("abcd"));
  for (const bad of ["0", "-1", "five", "99999999"]) assert.throws(() => loadConfig({ ...tokens, HELM_IDLE_OFF_MIN: bad }), /HELM_IDLE_OFF_MIN/);
});

test("the process ends cleanly although the glasses are waiting, so that Fly.io leaves it off", async () => {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const dir = mkdtempSync(join(tmpdir(), "helm-idle-"));
  const child = spawn(process.execPath, ["src/index.ts"], {
    cwd: new URL("..", import.meta.url),
    env: { ...process.env, HELM_DEV: "1", PORT: String(port), HELM_DATA_DIR: dir, BACKUP_URL: "", HELM_IDLE_OFF_MIN: "0.02" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = once(child, "exit");
  let log = "";
  child.stdout.on("data", (chunk) => (log += chunk));
  while (!log.includes("Helm server on port")) await once(child.stdout, "data");
  const waiting = fetch(`http://127.0.0.1:${port}/v1/device/next?wait=25`, { headers: { authorization: "Bearer dev-device" } }).catch(() => null);
  assert.deepEqual(await ended, [0, null]);
  await waiting;
  rmSync(dir, { recursive: true });
  assert.match(log, /Turning off/);
});
