// The to-do list. It opens on "todo", and what is said about it goes to an agent together with the list.
import { randomUUID } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import { type Todo, type TodoContext, TODOS_MAX, todoPages } from "../../../shared/contract.ts";
import type { Sql } from "../db.ts";
import type { TodoChange } from "../input.ts";
import { writeLog } from "../log.ts";
import type { Responses } from "../responses.ts";
import type { Turn, Turns } from "../turns.ts";
import type { Draft, Module, Reaction } from "./module.ts";

export class TodoModule implements Module {
  readonly id = "todo";
  readonly opensOn = /^[^\p{L}\p{N}]*to[- ]?dos?(?![\p{L}\p{N}'-])/iu;
  #turns: Turns;
  #responses: Responses;

  constructor(turns: Turns, responses: Responses) {
    this.#turns = turns;
    this.#responses = responses;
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
    return { source: "To-do list", text: "To-do list", pages: pages.map(({ text }) => text), context: pages.map(({ ids }) => ids) };
  }

  async respond(turn: Turn, { card, page, option, text }: Reaction): Promise<false | void> {
    if (!turn.on.agents) return false;
    const todos = turn.on.todo ? (await readTodos(turn.sql)).map(({ id, text }) => ({ id, text })) : [];
    const shown = (card.context as string[][])[page] ?? [];
    const context: TodoContext = { todos, on: todos.map(({ id }) => id).filter((id) => shown.includes(id)) };
    await this.#responses.add(turn, { option, text, card, context, source: null });
  }
}

async function readTodos(sql: Sql): Promise<Todo[]> {
  const { rows } = await sql.query<Omit<Todo, "created_at"> & { created_at: Date }>("select id, text, created_at from todos order by seq");
  return rows.map((row) => ({ ...row, created_at: row.created_at.toISOString() }));
}
