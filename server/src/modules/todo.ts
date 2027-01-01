// The to-do list. It opens on "todo", and what the wearer says about it changes it.
import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import { TOKENS_A_DAY, type Todo, TODOS_MAX, todoPages } from "../../../shared/contract.ts";
import type { Sql } from "../db.ts";
import { nameOf, whyOf } from "../deepseek.ts";
import { TodoChange, check } from "../input.ts";
import { writeLog } from "../log.ts";
import type { Screen } from "../screen.ts";
import type { TodoAgent } from "../todo-agent.ts";
import type { Turn, Turns } from "../turns.ts";
import type { Usage } from "../usage.ts";
import type { Draft, Module, Reaction } from "./module.ts";

const SOURCE = "To-do list";
type Item = Pick<Todo, "id" | "text">;

export class TodoModule implements Module {
  readonly id = "todo";
  readonly opensOn = /^[^\p{L}\p{N}]*to[- ]?dos?(?![\p{L}\p{N}'-])/iu;
  #turns: Turns;
  #screen: Screen;
  #usage: Usage;
  #agent: TodoAgent | undefined;
  #busy = Promise.resolve(); // one after the other, so that the limit holds

  constructor({ turns, screen, usage, agent }: { turns: Turns; screen: Screen; usage: Usage; agent?: TodoAgent }) {
    this.#turns = turns;
    this.#screen = screen;
    this.#usage = usage;
    this.#agent = agent;
  }

  /** The list, after this change. What is there already, or already gone, is skipped, so a retry is safe. */
  todos({ add, remove }: z.output<typeof TodoChange> = { add: [], remove: [] }): Promise<Todo[]> {
    return this.#turns.locked(async ({ sql, now, on }) => {
      if (!on.todo) throw new HTTPException(403, { message: "To-dos are switched off in Helm." });
      const done = await sql.query<{ text: string }>("delete from todos where id in (select value from json_each($1)) returning text", [JSON.stringify(remove)]);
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
    });
  }

  async open({ sql }: Turn): Promise<Draft> {
    const pages = todoPages(await readTodos(sql));
    return { source: SOURCE, text: SOURCE, pages: pages.map(({ text }) => text), context: pages.map(({ ids }) => ids) };
  }

  async respond(turn: Turn, { card, page, text }: Reaction): Promise<Draft | false | void> {
    if (!turn.on.todo) return false;
    if (!this.#agent) return { source: SOURCE, text: "To change the list by voice, the server needs a DeepSeek key" };
    if (!text) return;
    const list = await readTodos(turn.sql);
    const at = (card.context as string[][] | null)?.[page] ?? [];
    // Not awaited: everything else would wait for DeepSeek
    this.#busy = this.#busy.then(() => this.#change(text, list, at)).catch((error) => console.error(`To-do list could not show a card: ${nameOf(error)}`));
  }

  async #change(said: string, list: Item[], at: string[]): Promise<void> {
    const text = await this.#obey(said, list, at).catch((error: unknown) => {
      const why = whyOf(error);
      console.error(`To-do list could not be changed: ${why || nameOf(error)}`);
      return `The to-do list could not be changed${why && `: ${why}`}`;
    });
    await this.#screen.publish("todo", { source: SOURCE, text, urgency: "high", asked_for: true });
  }

  /** What to say about it. */
  async #obey(said: string, list: Item[], at: string[]): Promise<string> {
    if ((await this.#usage.used()).today.tokens >= TOKENS_A_DAY) return "Changes by voice are done for today";
    const { say, add, remove } = await this.#agent!(said, list, at);
    if (add.length + remove.length) await this.todos(check(TodoChange, { add, remove }, 422));
    return say;
  }
}

async function readTodos(sql: Sql): Promise<Todo[]> {
  const { rows } = await sql.query<Omit<Todo, "created_at"> & { created_at: Date }>("select id, text, created_at from todos order by seq");
  return rows.map((row) => ({ ...row, created_at: row.created_at.toISOString() }));
}
