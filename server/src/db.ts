import { PGlite } from "@electric-sql/pglite";
import { mkdirSync } from "node:fs";
import pg from "pg";

export interface Sql {
  query<T>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Db extends Sql {
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = [
  // Stops two starting servers from creating the same table at once.
  `select pg_advisory_xact_lock(4256)`,
  `create table if not exists cards (
    seq bigint generated always as identity primary key,
    id text not null unique,
    module text not null,
    source text not null,
    text text not null,
    pages jsonb,
    body text,
    options jsonb not null,
    confirm boolean not null,
    context jsonb,
    urgency text not null,
    status text not null,
    gate_reason text not null,
    answer int,
    answered_via text,
    repeats int not null default 0,
    created_at timestamptz not null,
    delivered_at timestamptz,
    answered_at timestamptz,
    expires_at timestamptz,
    lit boolean not null,
    dedupe_key text,
    idempotency_key text unique
  )`,
  // Cards had a kind until December 2026. Those with options are questions. The index on it goes with it
  "alter table cards add column if not exists module text not null default 'agents'",
  "alter table cards add column if not exists pages jsonb",
  "alter table cards add column if not exists context jsonb",
  "alter table cards drop column if exists kind",
  `create index if not exists cards_open on cards (status) where status in ('queued', 'held', 'delivered')`,
  `create index if not exists cards_created on cards (created_at)`,
  `create index if not exists cards_dedupe on cards (source, dedupe_key) where dedupe_key is not null`,
  `create table if not exists hooks (
    id text primary key,
    name text not null,
    template text,
    secret_hash text not null,
    created_at timestamptz not null,
    last_used_at timestamptz
  )`,
  // Events already handled, so that retries do nothing. Glances keep their result.
  `create table if not exists device_events (
    type text not null,
    event_id text not null,
    result jsonb,
    created_at timestamptz not null,
    primary key (type, event_id)
  )`,
  // The captain's log. Its order is the time, not `seq`: an expiry is noticed late.
  `create table if not exists log (
    seq bigint generated always as identity primary key,
    at timestamptz not null,
    what text not null,
    card_id text,
    photo_id text,
    note text,
    drill boolean not null
  )`,
  "create index if not exists log_at on log (at desc, seq desc)",
  `create table if not exists photos (
    seq bigint generated always as identity primary key,
    id text not null unique,
    image bytea not null,
    note text,
    created_at timestamptz not null
  )`,
  // What the wearer chose and said. Until December 2026 it was only what they said, in "messages"
  `do $$ begin
    if to_regclass('messages') is not null and to_regclass('responses') is null then
      alter table messages rename to responses;
      alter table responses alter column text drop not null;
      alter table responses drop column if exists todo_ids;
    end if;
  end $$`,
  `create table if not exists responses (
    seq bigint generated always as identity primary key,
    id text not null unique,
    text text,
    card_id text,
    created_at timestamptz not null,
    read_at timestamptz
  )`,
  "alter table responses add column if not exists option text",
  "alter table responses add column if not exists context jsonb",
  "alter table responses add column if not exists source text", // the agent it is for; null = whoever listens
  `create table if not exists todos (
    seq bigint generated always as identity primary key,
    id text not null unique,
    text text not null,
    created_at timestamptz not null
  )`,
  // What Helm's own agent used, one row for each day in UTC
  `create table if not exists usage (
    day date primary key,
    calls int not null,
    input int not null,
    cached int not null,
    output int not null
  )`,
  // One row. Locking it is what makes changes to cards take turns (see store.ts).
  `create table if not exists state (
    id int primary key check (id = 1),
    gate jsonb not null,
    last_seen_at timestamptz,
    battery int
  )`,
  `insert into state (id, gate) values (1, '{"rules": [], "quiet": null, "max_now_per_hour": 12}')
    on conflict (id) do nothing`,
  // It was called the watch until December 2026
  `do $$ begin
    if exists (select from information_schema.columns where table_schema = current_schema() and table_name = 'state' and column_name = 'watch')
    then alter table state rename column watch to info_bar; end if;
  end $$`,
  "alter table state add column if not exists info_bar jsonb", // null = as in the contract's INFO_BAR_DEFAULT
  "update log set what = 'info-bar' where what = 'watch'",
  "alter table state add column if not exists features jsonb", // only those that were ever switched; the rest is as in FEATURES
];

/** Makes what is missing, and brings older data up to date. */
export const prepare = (db: Db): Promise<void> =>
  db.transaction(async (sql) => {
    for (const statement of SCHEMA) await sql.query(statement);
  });

/** Opens Postgres for a URL, or embedded PGlite for a folder ("memory://" keeps nothing). */
export async function openDatabase(where: { url: string } | { dir: string }): Promise<Db> {
  const db = "url" in where ? openPostgres(where.url) : await openPglite(where.dir);
  await prepare(db);
  return db;
}

async function openPglite(dir: string): Promise<Db> {
  if (!dir.startsWith("memory://")) mkdirSync(dir, { recursive: true });
  return PGlite.create(dir);
}

const on = (target: pg.Pool | pg.PoolClient): Sql => ({
  query: async <T>(text: string, params?: unknown[]) => ({ rows: (await target.query(text, params)).rows as T[] }),
});

function openPostgres(url: string): Db {
  // An open connection keeps Neon awake, so let go of idle ones quickly.
  const pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 5_000, connectionTimeoutMillis: 10_000 });
  pool.on("error", (error) => console.error("An idle database connection failed:", error.message));
  return {
    ...on(pool),
    async transaction(work) {
      const client = await pool.connect();
      let broken = false;
      try {
        await client.query("begin");
        const result = await work(on(client));
        await client.query("commit");
        return result;
      } catch (error) {
        await client.query("rollback").catch(() => (broken = true));
        throw error;
      } finally {
        client.release(broken);
      }
    },
    close: () => pool.end(),
  };
}
