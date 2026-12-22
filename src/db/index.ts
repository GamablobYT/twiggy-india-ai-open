import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const MIGRATIONS = "./drizzle";
const LOCAL_DIR = "./.pglite";

// Next.js can load this module more than once per process, and the embedded
// database must only ever be opened once, so the handle lives on globalThis.
const store = globalThis as unknown as { twiggyDb?: Promise<Db> };

async function openPglite(dataDir: string | undefined): Promise<Db> {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const db = drizzle(new PGlite(dataDir), { schema });
  await migrate(db, { migrationsFolder: MIGRATIONS });
  return db as unknown as Db;
}

async function openPostgres(url: string): Promise<Db> {
  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  return drizzle(new Pool({ connectionString: url, max: 5 }), { schema }) as unknown as Db;
}

async function open(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) return openPostgres(url);
  if (process.env.VERCEL) throw new Error("DATABASE_URL is required when deployed");
  return openPglite(LOCAL_DIR);
}

export function getDb(): Promise<Db> {
  return (store.twiggyDb ??= open());
}

/** Tests use a private in-memory database. */
export async function useMemoryDb(): Promise<Db> {
  store.twiggyDb = openPglite(undefined);
  return store.twiggyDb;
}
