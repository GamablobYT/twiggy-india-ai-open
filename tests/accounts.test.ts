import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { createEvalUser, issueToken, login, revokeToken, signup, updateProfile, userForToken } from "@/core/accounts";
import { signupInput } from "@/core/schemas";
import type { Db } from "@/db";
import { credentials, users } from "@/db/tables";
import { expectRefusal, freshDb, makeUser } from "./helpers";

let db: Db;
beforeAll(async () => void (db = await freshDb()));

const form = (email: string) => signupInput.parse({ email, password: "correct horse", city: "pune", diet: "Vegetarian", allergens: ["nuts"], budget: 400 });

test("sign up, log in, and refuse wrong details", async () => {
  const user = await signup(form("A@Example.com"));
  expect(user).toMatchObject({ email: "a@example.com", city: "Pune", diet: "veg", allergens: ["peanut", "tree_nut"], budget: 400 });
  expect(user.passwordHash).not.toContain("correct horse");
  expect((await login({ email: "a@example.com", password: "correct horse" })).id).toBe(user.id);
  await expectRefusal(login({ email: "a@example.com", password: "wrong" }), "UNAUTHORIZED");
  await expectRefusal(login({ email: "nobody@example.com", password: "wrong" }), "UNAUTHORIZED");
  await expectRefusal(signup(form("a@example.com")), "EMAIL_TAKEN");
});

test("tokens are stored hashed, expire, and can be revoked", async () => {
  const user = await makeUser();
  const { token } = await issueToken(user.id, "mcp");
  expect((await userForToken(token))?.id).toBe(user.id);
  const rows = await db.select().from(credentials).where(eq(credentials.userId, user.id));
  expect(JSON.stringify(rows)).not.toContain(token);
  await revokeToken(token);
  expect(await userForToken(token)).toBeUndefined();

  const old = await issueToken(user.id, "mcp");
  await db.update(credentials).set({ expiresAt: new Date(0) }).where(eq(credentials.userId, user.id));
  expect(await userForToken(old.token)).toBeUndefined();
});

test("the eval profile from the brief makes a fresh user each time", async () => {
  const profile = { diet: "eggetarian", allergens: ["peanut"], city: "Mumbai", budget: 500 };
  const a = await createEvalUser(profile), b = await createEvalUser(profile);
  expect(a.user).toMatchObject({ ...profile, address: "City centre, Mumbai" });
  expect(a.user.id).not.toBe(b.user.id);
  expect(await db.$count(users, eq(users.id, a.user.id))).toBe(1);
  await expectRefusal(createEvalUser({ diet: "keto" }), "INVALID_INPUT");
  await expectRefusal(createEvalUser({ city: "Atlantis" }), "INVALID_INPUT");
});

test("moving city moves the delivery point, and a far-off location is refused", async () => {
  const user = await makeUser({ city: "Delhi", address: "12 Old Street" });
  expect(await updateProfile(user, { city: "Chennai" })).toMatchObject({ city: "Chennai", lat: 13.069, address: "City centre, Chennai" });
  await expectRefusal(updateProfile(user, { lat: 51.5, lng: -0.12 }), "INVALID_INPUT");
});
