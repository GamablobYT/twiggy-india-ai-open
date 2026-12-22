import { expect } from "vitest";
import { createEvalUser } from "@/core/accounts";
import { clearCatalogueCache } from "@/core/catalogue";
import { AppError, type ErrorCode } from "@/core/errors";
import { useDb, type Db } from "@/db";
import { onPostgres } from "@/db/dialect";
import { seed } from "@/db/seed";

/** Postgres is what we deploy on, so every test runs on it as well as on SQLite. */
async function memoryDb(): Promise<Db> {
  if (!onPostgres) return (await import("@/db/sqlite")).openSqlite(":memory:");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const db = drizzle(new PGlite());
  await migrate(db, { migrationsFolder: "./drizzle/pg" });
  return db as unknown as Db;
}

/** A private in-memory database with the full dataset. */
export async function freshDb() {
  const db = await memoryDb();
  useDb(db);
  await seed(db);
  clearCatalogueCache();
  return db;
}

type Profile = Parameters<typeof createEvalUser>[0];
export const makeUser = async (profile: Profile = {}) => (await createEvalUser(profile)).user;

export async function expectRefusal(promise: Promise<unknown>, code: ErrorCode): Promise<AppError> {
  const error = await promise.then(() => null, (e) => e);
  expect(error, `expected ${code}, but it succeeded`).toBeInstanceOf(AppError);
  expect(error.code).toBe(code);
  return error;
}

/** Defaults that the input schema would normally fill in. */
export const add = (dish_id: string, quantity = 1, extra: { avoid_allergens?: string[]; veg_only?: boolean; replace_cart?: boolean } = {}) =>
  ({ dish_id, quantity, ...extra });
