import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { onPostgres } from "./dialect";

export type Db = PgDatabase<PgQueryResultHKT>;

const LOCAL_FILE = "./.data/twiggy.db";

// Next.js can load this module more than once per process, and the database
// must only be opened once, so the handle lives on globalThis.
const store = globalThis as unknown as { twiggyDb?: Promise<Db> };

async function openPostgres(url: string): Promise<Db> {
  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const pool = new Pool({ connectionString: url, max: 5 });
  // Neon closes idle connections when it goes to sleep. Without a listener that would end the
  // whole process. The pool has already dropped the connection and opens a new one when needed.
  pool.on("error", (e) => console.warn("An idle database connection was closed:", e.message));
  return drizzle(pool) as unknown as Db;
}

/** The local file sets itself up, so `npm run dev` works on a fresh clone. */
async function openLocal(): Promise<Db> {
  const { openSqlite } = await import("./sqlite");
  const db = await openSqlite(LOCAL_FILE);
  const { restaurants } = await import("./tables");
  if (!(await db.select().from(restaurants).limit(1)).length) await (await import("./seed")).seed(db);
  return db;
}

async function open(): Promise<Db> {
  if (process.env.DATABASE_URL) return openPostgres(process.env.DATABASE_URL);
  if (process.env.VERCEL) throw new Error("DATABASE_URL is required when deployed");
  return openLocal();
}

export function getDb(): Promise<Db> {
  return (store.twiggyDb ??= open());
}

/** Tests supply their own private database. */
export const useDb = (db: Db) => (store.twiggyDb = Promise.resolve(db));

/** Locks the rows a query reads. SQLite needs no lock: its transactions already run one at a time. */
export function forUpdate<Q extends { for: (strength: "update", config?: never) => unknown }>(query: Q, of?: unknown): Q {
  return onPostgres ? (query.for("update", (of ? { of } : undefined) as never) as Q) : query;
}
