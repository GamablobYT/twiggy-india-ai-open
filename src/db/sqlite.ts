import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle, type AsyncRemoteCallback } from "drizzle-orm/sqlite-proxy";
import { migrate } from "drizzle-orm/sqlite-proxy/migrator";
import type { Db } from "./index";

/**
 * SQLite through Node's built-in driver. There is one connection, so a queue
 * makes each transaction run alone: without it, a statement from another
 * request could land inside an open transaction and be rolled back with it.
 */
export async function openSqlite(file: string): Promise<Db> {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const connection = new DatabaseSync(file);
  connection.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");

  const execute: AsyncRemoteCallback = async (query, params, method) => {
    const statement = connection.prepare(query);
    if (method === "run") {
      statement.run(...params);
      return { rows: [] };
    }
    statement.setReturnArrays(true);
    const rows = statement.all(...params) as unknown[];
    // Drizzle expects a single row, not a list of one, for "get".
    return { rows: method === "get" ? (rows[0] as unknown[]) : rows };
  };

  let queue: Promise<unknown> = Promise.resolve();
  const alone = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };

  const inside = drizzle(execute);
  await migrate(inside, async (statements) => {
    connection.exec("BEGIN");
    try {
      statements.forEach((s) => connection.exec(s));
      connection.exec("COMMIT");
    } catch (e) {
      connection.exec("ROLLBACK");
      throw e;
    }
  }, { migrationsFolder: "./drizzle/sqlite" });

  const db = drizzle((...args) => alone(() => execute(...args)));
  db.transaction = ((work: Parameters<typeof inside.transaction>[0]) =>
    alone(() => inside.transaction(work, { behavior: "immediate" }))) as typeof db.transaction;
  return db as unknown as Db;
}
