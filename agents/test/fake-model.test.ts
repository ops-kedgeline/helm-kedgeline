import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeModel } from "./fake-model.ts";

test("a request from another test that had this port before changes nothing", async () => {
  const fake = await fakeModel(["Hello."]);
  try {
    assert.equal((await fetch(new URL("/healthz", fake.url), { signal: AbortSignal.timeout(5_000) })).status, 404);
    assert.equal((await fake.model.chat([{ role: "user", content: "Hi" }], [])).message.content, "Hello.");
    assert.equal(fake.requests.length, 1);
  } finally {
    fake.stop();
  }
});
