import { expect } from "vitest";
import { createEvalUser } from "@/core/accounts";
import { clearCatalogueCache } from "@/core/catalogue";
import { AppError, type ErrorCode } from "@/core/errors";
import { useMemoryDb } from "@/db";
import { seed } from "@/db/seed";

/** A private in-memory database with the full dataset. */
export async function freshDb() {
  const db = await useMemoryDb();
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
