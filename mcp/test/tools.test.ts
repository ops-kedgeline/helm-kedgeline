// The seven tools, driven by a real MCP client over stdio and over HTTP.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult, Progress } from "@modelcontextprotocol/sdk/types.js";
import { TOKEN, startFakeApi, type FakeApi } from "./fake-api.ts";
import { connectHttp, connectStdio, startHttp, until } from "./helpers.ts";

for (const kind of ["stdio", "http"] as const) {
  describe(`tools over ${kind}`, () => {
    let api: FakeApi;
    let client: Client;
    let stopHttp = async () => {};

    before(async () => {
      api = await startFakeApi();
      if (kind === "stdio") client = await connectStdio(api.url, TOKEN);
      else {
        const http = await startHttp(api.url);
        stopHttp = http.stop;
        client = await connectHttp(http.url, TOKEN);
      }
      await client.listTools(); // makes the client check results against the output schemas
    });
    after(async () => {
      await client?.close();
      await stopHttp();
      await api?.stop();
    });

    async function call(name: string, args: Record<string, unknown> = {}, options = {}) {
      const result = (await client.callTool({ name, arguments: args }, undefined, options)) as CallToolResult;
      const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
      assert.ok(!text.includes(TOKEN), "a result must never include the token");
      return { text, isError: result.isError ?? false, data: (result.structuredContent ?? {}) as Record<string, any> };
    }
    const ask = (args: Record<string, unknown> = {}, options = {}) =>
      call("ask_user", { question: "Deploy v2.3 to production?", options: ["Deploy", "Wait"], source: "tester", wait_s: 5, ...args }, options);

    test("offers exactly the seven tools", async () => {
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name).sort(), ["ask_user", "check_answer", "glasses_status", "latest_photo", "next_message", "show_card", "todo_list"]);
    });

    test("next_message gives what was said or chosen, and what it was about", async () => {
      const nothing = await call("next_message", { wait_s: 0, source: "deploy agent" });
      assert.deepEqual([nothing.text.split("\n")[0], nothing.data.text], ["The wearer has not said anything new.", null]);
      assert.equal(api.requests.at(-1), "GET /v1/responses/next?source=deploy+agent&wait=0");
      const created_at = new Date(Date.now() - 5 * 60_000).toISOString();
      const reply_to = { id: "c1", text: "Build failed", body: null, source: "ci" };
      const card = { ...reply_to, module: "agents" as const };
      api.responses.push(
        { id: "m1", text: "Try again", option: null, created_at, card, context: { run: 7 } },
        { id: "m2", text: "Hello", option: null, created_at, card: null, context: null },
        { id: "m3", text: null, option: "Retry", created_at, card, context: null },
      );
      const { text, data } = await call("next_message", { wait_s: 1 });
      assert.match(text, /^The wearer said 5 minutes ago, about "Build failed" from ci: "Try again"/);
      assert.deepEqual(data, { text: "Try again", option: null, said_at: created_at, reply_to, context: { run: 7 } });
      assert.match((await call("next_message", {})).text, /^The wearer said 5 minutes ago: "Hello"/);
      const chosen = await call("next_message", {});
      assert.match(chosen.text, /^The wearer chose 5 minutes ago, about "Build failed" from ci: "Retry"/);
      assert.deepEqual([chosen.data.text, chosen.data.option], [null, "Retry"]);
    });

    test("next_message gives the to-do list that was said in, and the items on the page", async () => {
      const context = { todos: [{ id: "a", text: "Buy milk" }, { id: "b", text: "Call Ann" }], on: ["b"] };
      const card = { id: "t", module: "todo" as const, source: "To-do list", text: "To-do list", body: null };
      api.responses.push({ id: "m", text: "This is done", option: null, created_at: new Date().toISOString(), card, context });
      const { text, data } = await call("next_message", { wait_s: 0 });
      assert.match(text, /ago, in the to-do list: "This is done"/);
      assert.deepEqual(data.context, context);
    });

    test("todo_list reads and changes the list, and says when it is switched off", async () => {
      api.todos = null;
      const off = await call("todo_list");
      assert.deepEqual([off.isError, off.text], [true, "To-dos are switched off in Helm."]);
      api.todos = [];
      const before = api.requests.length;
      assert.equal((await call("todo_list")).text, "The list is empty.");
      assert.equal((await call("todo_list", { add: ["Milk", "Eggs"] })).text, "todo-Milk Milk\ntodo-Eggs Eggs");
      assert.equal((await call("todo_list", { add: ["Tea"], remove: ["todo-Milk"] })).text, "todo-Eggs Eggs\ntodo-Tea Tea");
      assert.deepEqual(api.requests.slice(before), ["GET /v1/todos", "POST /v1/todos", "POST /v1/todos"]);
      assert.equal((await call("todo_list", { add: "Milk" })).isError, true);
    });

    test("latest_photo gives the picture, its age and the note, and says when there is none", async () => {
      const none = await call("latest_photo");
      assert.deepEqual([none.isError, none.text], [true, "The wearer has not sent a photo."]);

      const created_at = new Date(Date.now() - 5 * 60_000).toISOString();
      api.photo = { id: "p1", note: "What is this?", created_at, image: "/9j/AA==" };
      const { text, data } = await call("latest_photo");
      assert.match(text, /^Sent 5 minutes ago, with the note "What is this\?"\./);
      assert.deepEqual(data, { id: "p1", note: "What is this?", taken_at: created_at });
      const { content } = (await client.callTool({ name: "latest_photo", arguments: {} })) as CallToolResult;
      assert.deepEqual(content[1], { type: "image", data: "/9j/AA==", mimeType: "image/jpeg" });

      api.photo = { ...api.photo, note: null };
      assert.match((await call("latest_photo")).text, /without a note/);
      api.failures.push({ match: "GET /v1/photos", status: 500 });
      assert.match((await call("latest_photo")).text, /The database is away/);
      api.photo = null;
    });

    test("show_card reports queued, held, dropped, cut and merged", async () => {
      const queued = await call("show_card", { text: "Deploy done", dedupe_key: "deploy" });
      assert.match(queued.text, /on its way/);
      assert.equal(queued.data.cut, false);
      assert.equal(api.last().source, "agent");

      const merged = await call("show_card", { text: "Deploy done again", dedupe_key: "deploy" });
      assert.match(merged.text, /merged/);
      assert.equal(merged.data.id, queued.data.id);

      api.nextStatus = "held";
      api.gateReason = "held: quiet hours";
      const held = await call("show_card", { text: "one two three four five six seven eight nine ten ".repeat(26) });
      assert.equal(held.isError, false);
      assert.match(held.text, /held until .*quiet hours.*normal/);
      assert.match(held.text, /too long for 27 lines/);
      assert.equal(held.data.cut, true);

      assert.equal((await call("show_card", { text: "one two three four five six seven eight nine ten ".repeat(18) })).data.cut, false, "it has pages");

      api.nextStatus = "dropped";
      api.gateReason = "dropped: rule 1";
      const dropped = await call("show_card", { text: "Noise" });
      assert.equal(dropped.isError, false);
      assert.match(dropped.text, /will not be shown/);
      api.nextStatus = "queued";
    });

    test("ask_user waits, sends progress and returns the choice", async () => {
      const progress: Progress[] = [];
      const pending = ask({ confirm: true }, { onprogress: (update: Progress) => progress.push(update) });
      await until(() => api.polling === 1);
      assert.equal(api.last().confirm, true);
      api.close(api.last().id, { status: "answered", answer: 1, answered_via: "glasses" });
      const result = await pending;
      assert.equal(result.text, 'The wearer chose "Wait".');
      assert.deepEqual([result.data.answered, result.data.answer, result.data.answer_index], [true, "Wait", 1]);
      assert.ok(progress.length >= 1);
      assert.equal(progress[0].total, 5);
    });

    test("ask_user gives up waiting without inventing an answer, and check_answer finds it later", async () => {
      const started = Date.now();
      const result = await ask({ wait_s: 1 });
      assert.ok(Date.now() - started < 3000);
      assert.equal(result.isError, false);
      assert.match(result.text, /^Not answered yet\./);
      assert.deepEqual([result.data.answered, result.data.answer, result.data.answer_index], [false, null, null]);

      const { id } = result.data;
      assert.ok(result.text.includes(id));
      assert.match((await call("check_answer", { id })).text, /^Not answered yet\./);
      api.close(id, { status: "answered", answer: 0, answered_via: "web" });
      assert.equal((await call("check_answer", { id })).data.answer, "Deploy");
    });

    test("ask_user with wait_s 0 asks and does not poll", async () => {
      const before = api.requests.length;
      assert.match((await ask({ wait_s: 0 })).text, /^Not answered yet\./);
      assert.deepEqual(api.requests.slice(before), ["POST /v1/cards"]);
    });

    test("dismissed and expired questions have no answer", async () => {
      for (const status of ["dismissed", "expired"] as const) {
        const pending = ask();
        await until(() => api.polling === 1);
        api.close(api.last().id, { status });
        const result = await pending;
        assert.match(result.text, /(do not|Do not) assume one/i);
        assert.deepEqual([result.data.answered, result.data.answer], [false, null]);
      }
    });

    test("a retried ask_user returns to the first question", async () => {
      const first = await ask({ idempotency_key: `run-81-${kind}`, wait_s: 0 });
      const cards = api.cards.size;
      const second = ask({ idempotency_key: `run-81-${kind}` });
      await until(() => api.polling === 1);
      api.close(first.data.id, { status: "answered", answer: 0 });
      const result = await second;
      assert.equal(result.data.id, first.data.id);
      assert.equal(result.data.answer, "Deploy");
      assert.equal(api.cards.size, cards);

      const other = await ask({ idempotency_key: `run-81-${kind}`, question: "Delete all?" });
      assert.equal(other.isError, true);
      assert.match(other.text, /already belongs to a different question/);
    });

    test("a reply lost on the way does not ask twice", async () => {
      const cards = api.cards.size;
      api.failures.push({ match: "POST /v1/cards", status: 0 });
      const result = await ask({ wait_s: 0 });
      assert.equal(result.isError, false);
      assert.equal(api.cards.size, cards + 1);
    });

    test("ask_user survives a short outage while waiting", async () => {
      api.failures.push({ match: "GET /v1/cards/", status: 503 });
      const pending = ask();
      await until(() => api.polling === 1);
      api.close(api.last().id, { status: "answered", answer: 0 });
      assert.equal((await pending).data.answer, "Deploy");
    });

    test("ask_user keeps the id when it cannot look for the answer", async () => {
      for (let n = 0; n < 5; n++) api.failures.push({ match: "GET /v1/cards/", status: 503 }); // on a slow computer it looks more than once
      const result = await ask({ wait_s: 1 });
      api.failures.length = 0;
      assert.equal(result.isError, true);
      assert.ok(result.text.includes(api.last().id));
      assert.match(result.text, /not known whether it was answered/);
    });

    test("cancelling stops the polling and leaves the question open", async () => {
      const abort = new AbortController();
      const pending = ask({ wait_s: 60 }, { signal: abort.signal });
      await until(() => api.polling === 1);
      abort.abort("no longer needed");
      await assert.rejects(pending);
      await until(() => api.polling === 0);
      const seen = api.requests.length;
      await sleep(1300); // longer than the pause between polls
      assert.equal(api.requests.length, seen);
      assert.equal(api.last().status, "queued");
      assert.equal((await call("glasses_status")).isError, false); // the connection still works
    });

    test("says which text is too long, and asks nothing", async () => {
      const before = api.creates();
      const result = await ask({ question: "Should I deploy version two point three to production right now, or wait for the rest of the team to come back? ".repeat(12), options: ["Yes", "Definitely not this week"] });
      assert.equal(result.isError, true);
      assert.match(result.text, /question needs \d pages on the glasses and the limit is 3\./);
      assert.match(result.text, /Option 2, "Definitely not this week", has 24 characters and the limit is 18/);
      assert.match((await ask({ options: ["Yes", "Yes"] })).text, /must all be different/);
      assert.equal((await ask({ options: ["Yes"] })).isError, true);
      assert.equal(api.creates(), before);
    });

    test("passes on the server's reason and hides the token", async () => {
      const refused = await ask({ source: "refused" });
      assert.equal(refused.isError, true);
      assert.equal(refused.text, "Nothing was asked. This source is not allowed [token].");
      api.failures.push({ match: "POST /v1/cards", status: 500 });
      assert.match((await call("show_card", { text: "Hello" })).text, /The database is away/);
    });

    test("check_answer refuses ids that are not questions", async () => {
      assert.match((await call("check_answer", { id: "nope" })).text, /no question with the id "nope"/);
      const before = api.requests.length;
      assert.equal((await call("check_answer", { id: "../status" })).isError, true);
      assert.equal(api.requests.length, before);
      const card = await call("show_card", { text: "Info" });
      assert.match((await call("check_answer", { id: card.data.id })).text, /not a question/);
    });

    test("says where an open question or a merged card is now", async () => {
      const { data } = await ask({ wait_s: 0 });
      for (const [change, expected] of [
        [{ status: "queued" }, /on its way to the glasses/],
        [{ status: "held", gate_reason: "held: quiet hours" }, /held until the wearer next looks \(quiet hours\)/],
        [{ status: "delivered" }, /was shown on the glasses/],
      ] as const) {
        api.close(data.id, change);
        const now = await call("check_answer", { id: data.id });
        assert.match(now.text, expected);
        assert.match(now.text, /Do not assume an answer/);
        assert.equal(now.isError, false);
      }
      const card = { text: "Build 42 passed", dedupe_key: `build-42-${kind}` };
      const first = await call("show_card", card);
      api.close(first.data.id, { status: "delivered" });
      assert.match((await call("show_card", card)).text, /already shown, so the glasses do not light up again/);
      api.close(first.data.id, { status: "dismissed" });
      assert.match((await call("show_card", card)).text, /The card is dismissed/);
    });

    test("check_answer passes on trouble other than an unknown id", async () => {
      api.failures.push({ match: "GET /v1/cards/", status: 500 });
      const result = await call("check_answer", { id: "card-1" });
      assert.equal(result.isError, true);
      assert.match(result.text, /The database is away/);
    });

    test("glasses_status", async () => {
      const result = await call("glasses_status");
      assert.match(result.text, /last seen 5 minutes ago.*81%.*Open questions: 1/);
      assert.equal(result.data.battery, 81);
      assert.equal(result.data.open_questions, 1);
    });
  });
}
