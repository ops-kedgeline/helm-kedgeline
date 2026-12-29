// A copy of the database in Postgres (Neon), in case the server's disk is lost. Photos are never in it.
// It connects only for as long as a copy takes, so that Neon can sleep in between.
import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { promisify } from "node:util";
import { gunzipSync, gzip } from "node:zlib";
import pg from "pg";
import type { Db } from "./db.ts";

/** Half of what Neon stores for free. The oldest copies make room for new ones. */
const SPACE_BYTES = 500_000_000;
// Each copy wakes Neon for about 5 minutes. One an hour uses at most 16 of the 100 free compute hours a month.
export const EVERY_MS = 60 * 60_000;

export interface Vault {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
  end(): Promise<void>;
}
export type OpenVault = () => Promise<Vault>;

export const postgres = (url: string): OpenVault => async () => {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 15_000, query_timeout: 60_000 });
  client.on("error", () => {}); // the query that runs into it fails by itself
  await client.connect();
  return client;
};

async function using<T>(open: OpenVault, work: (vault: Vault) => Promise<T>): Promise<T> {
  const vault = await open();
  try {
    await vault.query("create table if not exists backups (at timestamptz primary key, data bytea not null)");
    return await work(vault);
  } finally {
    await vault.end().catch(() => {});
  }
}

/** Brings back the newest copy if there is no database here. True if it did. Throws if the copies can't be reached:
 *  starting empty would let empty copies take the place of the good ones. */
export async function restore(open: OpenVault, path: string): Promise<boolean> {
  if (existsSync(path)) return false;
  const { rows } = await using(open, (vault) => vault.query("select data from backups order by at desc limit 1"));
  if (!rows[0]) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.new`, gunzipSync(rows[0].data));
  renameSync(`${path}.new`, path); // a half-written file never counts as the database
  return true;
}

export class Backup {
  #db: Db;
  #open: OpenVault;
  #space: number;
  #saved = -1; // db.changes() at the last copy
  #running: Promise<boolean> = Promise.resolve(false);

  constructor(db: Db, open: OpenVault, space = SPACE_BYTES) {
    this.#db = db;
    this.#open = open;
    this.#space = space;
  }

  /** Makes a copy, unless nothing changed since the last one. */
  copy(): Promise<boolean> {
    return (this.#running = this.#running.catch(() => false).then(() => this.#copy()));
  }

  async #copy(): Promise<boolean> {
    const changes = await this.#db.changes();
    if (changes === this.#saved) return false;
    const data = await promisify(gzip)(await this.#db.snapshot());
    await using(this.#open, async (vault) => {
      await vault.query("insert into backups (at, data) values (clock_timestamp(), $1)", [data]);
      const { rows } = await vault.query(
        `delete from backups where at < (select max(at) from backups) and at in (
          select at from (select at, sum(octet_length(data)) over (order by at desc) as total from backups) as sizes where total > $1)
         returning at`,
        [this.#space],
      );
      if (rows.length) await vault.query("vacuum backups"); // or Postgres goes on counting their space
    });
    this.#saved = changes;
    return true;
  }

  /** Every hour. `failed` is called once when the copies start to fail, not again until one works. */
  repeat(failed: (error: unknown) => void): void {
    let failing = false;
    setInterval(async () => {
      try {
        await this.copy();
        failing = false;
      } catch (error) {
        if (!failing) failed(error);
        failing = true;
      }
    }, EVERY_MS).unref();
  }
}
