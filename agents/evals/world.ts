// A pretend wearer behind the real agent tools, so nothing real is lit or sent.
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { HelmClient } from "../../mcp/src/client.ts";
import { createHelmMcpServer } from "../../mcp/src/server.ts";
import { CARD_LINES, CARD_PAGES, fit, isQuestion, toAscii, type Card, type Status, type Todo } from "../../shared/contract.ts";
import type { Tool } from "../src/agent.ts";

export type Wearer =
  | { does: "answer"; option: number; afterChecks?: number } // 0 = before ask_user returns
  | { does: "nothing" }
  | { does: "dismiss" };

export interface World {
  cards: Card[]; // every card and question, in order
  tools: Tool[]; // the Helm tools
  close(): Promise<void>;
}

export async function createWorld(wearer: Wearer, cardStatus: Status = "held"): Promise<World> {
  const cards: Card[] = [];
  const keys = new Map<string, Card>();
  const checks = new Map<string, number>();
  let todos: Todo[] = [];

  const add = (text: string, input: any, status: Status): Card => {
    const card: Card = {
      id: `c${cards.length + 1}`, module: "agents", source: input.source, text, pages: null, body: input.body ?? null, context: null,
      urgency: input.urgency ?? "normal", options: input.options ?? [], confirm: input.confirm ?? false,
      status, gate_reason: status === "held" ? "held: not urgent" : status === "dropped" ? "dropped: rule 1" : "now: a question",
      answer: null, answered_via: null, repeats: 0, created_at: new Date().toISOString(),
      delivered_at: null, answered_at: null, expires_at: null,
    };
    cards.push(card);
    return card;
  };
  /** What the wearer has done by now. */
  const settle = (card: Card): Card => {
    const seen = checks.get(card.id) ?? 0;
    checks.set(card.id, seen + 1);
    if (!isQuestion(card) || card.status !== "queued") return card;
    if (wearer.does === "dismiss") card.status = "dismissed";
    if (wearer.does === "answer" && seen >= (wearer.afterChecks ?? 0)) {
      Object.assign(card, { status: "answered", answer: Math.min(wearer.option, card.options.length - 1), answered_via: "glasses" });
    }
    return card;
  };

  const helm: HelmClient = {
    async createCard(input) {
      if (input.options?.length) {
        const asked = input.idempotency_key && keys.get(input.idempotency_key);
        if (asked) return settle(asked);
        const card = add(input.text, input, "queued");
        if (input.idempotency_key) keys.set(input.idempotency_key, card);
        return settle(card);
      }
      const key = input.dedupe_key && `card/${input.source}/${input.dedupe_key}`;
      const text = fit(toAscii(input.text), CARD_LINES * CARD_PAGES).join("\n");
      const old = key && keys.get(key);
      if (old) return Object.assign(old, { text, repeats: old.repeats + 1 });
      const card = add(text, input, input.urgency === "high" && cardStatus === "held" ? "queued" : cardStatus);
      if (key) keys.set(key, card);
      return card;
    },
    async getCard(id) {
      const card = cards.find((c) => c.id === id);
      if (!card) throw new Error("There is no such card.");
      return settle(card);
    },
    async getStatus() {
      return {
        device: { last_seen_at: new Date().toISOString(), battery: 64 },
        counts: { queued: 0, held: cards.length, open_asks: cards.filter((c) => c.status === "queued").length },
        now_last_hour: 1,
      };
    },
    async getPhoto() {
      throw new Error("The wearer has not sent a photo.");
    },
    async nextResponse() {
      return { response: null };
    },
    async todos({ add = [], remove = [] } = {}) {
      const created_at = new Date().toISOString();
      todos = [...todos.filter(({ id }) => !remove.includes(id)), ...add.map((text) => ({ id: randomUUID().slice(0, 8), text, created_at }))];
      return { todos };
    },
  };

  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createHelmMcpServer(helm);
  const client = new Client({ name: "evals", version: "1" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const { tools } = await client.listTools();

  return {
    cards,
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      parameters: tool.inputSchema,
      async run(input) {
        // The pretend wearer needs no waiting time, so a long wait returns at once
        const quick = tool.name === "ask_user" ? { ...input, wait_s: 0 } : input;
        const reply = await client.callTool({ name: tool.name, arguments: quick });
        const text = (reply.content as { type: string; text?: string }[]).map((part) => part.text ?? `[${part.type}]`).join("\n");
        if (reply.isError) throw new Error(text);
        // Both forms, as most MCP clients pass them on
        return `${text}\n${JSON.stringify(reply.structuredContent)}`;
      },
    })),
    close: () => client.close(),
  };
}
