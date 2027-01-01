// The database: one SQLite file on the server's own disk.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";

export interface Sql {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Db extends Sql {
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  /** Goes up with every row that is written. */
  changes(): Promise<number>;
  /** The database as the bytes of a file, for the backup. */
  snapshot(): Promise<Buffer>;
  close(): Promise<void>;
}

// Times are text in UTC, as in "2026-01-15T12:00:00.000Z", so they sort. `READ` turns columns back into what they were.
const SCHEMA = `
  create table if not exists cards (
    seq integer primary key autoincrement,
    id text not null unique,
    module text not null,
    source text not null,
    text text not null,
    pages text,
    body text,
    options text not null,
    confirm integer not null,
    context text,
    urgency text not null,
    status text not null,
    gate_reason text not null,
    answer integer,
    answered_via text,
    repeats integer not null default 0,
    created_at text not null,
    delivered_at text,
    answered_at text,
    expires_at text,
    lit integer not null,
    dedupe_key text,
    idempotency_key text unique
  );
  create index if not exists cards_open on cards (status) where status in ('queued', 'held', 'delivered');
  create index if not exists cards_created on cards (created_at);
  create index if not exists cards_dedupe on cards (source, dedupe_key) where dedupe_key is not null;
  -- Events already handled, so that retries do nothing. Glances keep their result.
  create table if not exists device_events (
    type text not null,
    event_id text not null,
    result text,
    created_at text not null,
    primary key (type, event_id)
  );
  -- The captain's log. Its order is the time, not seq: an expiry is noticed late.
  create table if not exists log (
    seq integer primary key autoincrement,
    at text not null,
    what text not null,
    card_id text,
    note text
  );
  create index if not exists log_at on log (at desc, seq desc);
  -- What the wearer chose and said. source = the agent it is for; null = whoever asks first
  create table if not exists responses (
    seq integer primary key autoincrement,
    id text not null unique,
    option text,
    text text,
    card_id text,
    context text,
    source text,
    created_at text not null,
    read_at text
  );
  create table if not exists todos (
    seq integer primary key autoincrement,
    id text not null unique,
    text text not null,
    created_at text not null
  );
  -- What DeepSeek used, one row for each day in UTC
  create table if not exists usage (
    day text primary key,
    calls integer not null,
    input integer not null,
    cached integer not null,
    output integer not null
  );
  -- One row. info_bar: how the wearer reads the time. features: only those that were ever switched
  create table if not exists state (
    id integer primary key check (id = 1),
    info_bar text,
    features text,
    last_seen_at text,
    battery integer
  );
  insert into state (id) values (1) on conflict (id) do nothing;
`;

/** What versions before 2027 had besides. All of it was empty or unused. */
const OLD = "drop table if exists photos; drop table if exists hooks";

const date = (value: unknown) => new Date(value as string);
const json = (value: unknown) => JSON.parse(value as string);
const READ: Record<string, (value: unknown) => unknown> = {
  at: date, created_at: date, delivered_at: date, answered_at: date, expires_at: date, last_seen_at: date, read_at: date,
  pages: json, options: json, context: json, result: json, info_bar: json, features: json,
  confirm: Boolean, lit: Boolean,
};

/** Opens the file, or makes it. ":memory:" keeps nothing. */
export function openDatabase(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  // "full" = what was answered is on the disk, even if the power fails right after.
  db.exec("pragma journal_mode = wal; pragma synchronous = full");
  db.exec(OLD);
  for (const [table, column] of [["log", "drill"], ["log", "photo_id"], ["state", "gate"]]) {
    if (db.prepare("select 1 from pragma_table_info(?) where name = ?").get(table, column)) db.exec(`alter table ${table} drop column ${column}`);
  }
  db.exec(SCHEMA);
  db.exec("update cards set module = 'agents' where module in ('webhooks', 'helper')");

  const prepared = new Map<string, StatementSync>();
  function run<T>(text: string, params: unknown[] = []): { rows: T[] } {
    let statement = prepared.get(text);
    if (!statement) prepared.set(text, (statement = db.prepare(text)));
    const values = params.map((value, i) => [`$${i + 1}`, typeof value === "boolean" ? Number(value) : value]);
    const rows = statement.all(Object.fromEntries(values) as Record<string, SQLInputValue>);
    return {
      rows: rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, value === null ? null : (READ[name]?.(value) ?? value)])) as T),
    };
  }

  // There is one connection, so everything takes turns: nothing can slip into the middle of a transaction.
  let last: Promise<unknown> = Promise.resolve();
  function alone<T>(work: () => T | Promise<T>): Promise<T> {
    const result = last.then(work);
    last = result.catch(() => {});
    return result;
  }

  return {
    query: <T>(text: string, params?: unknown[]) => alone(() => run<T>(text, params)),
    transaction: (work) =>
      alone(async () => {
        db.exec("begin immediate");
        try {
          const result = await work({ query: async <T>(text: string, params?: unknown[]) => run<T>(text, params) });
          db.exec("commit");
          return result;
        } catch (error) {
          if (db.isTransaction) db.exec("rollback");
          throw error;
        }
      }),
    changes: () => alone(() => run<{ n: number }>("select total_changes() as n").rows[0].n),
    snapshot: () =>
      alone(() => {
        const folder = mkdtempSync(join(tmpdir(), "helm-copy-"));
        const copy = join(folder, "helm.db");
        try {
          db.prepare("vacuum into ?").run(copy);
          return readFileSync(copy);
        } finally {
          rmSync(folder, { recursive: true });
        }
      }),
    close: () => alone(() => db.close()),
  };
}
