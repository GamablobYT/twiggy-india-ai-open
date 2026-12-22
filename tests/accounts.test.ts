import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import {
  changePassword, claimAccount, createEvalUser, issueToken, listTokens, login, removeToken, revokeToken, signup, updateProfile, userForToken,
} from "@/core/accounts";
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

test("a budget of zero means no budget", async () => {
  expect((await makeUser({ budget: 0 })).budget).toBeNull();
});

test("a guest can become an account and keeps everything", async () => {
  const guest = await makeUser({ diet: "jain", allergens: ["soy"] });
  const claimed = await claimAccount(guest, { email: "guest@example.com", password: "correct horse", name: "Asha" });
  expect(claimed).toMatchObject({ id: guest.id, name: "Asha", diet: "jain", allergens: ["soy"] });
  expect((await login({ email: "guest@example.com", password: "correct horse" })).id).toBe(guest.id);
  await expectRefusal(claimAccount(claimed, { email: "other@example.com", password: "correct horse" }), "INVALID_INPUT");
  await expectRefusal(claimAccount(await makeUser(), { email: "guest@example.com", password: "correct horse" }), "EMAIL_TAKEN");
});

test("a new password needs the old one, and logs out other browsers", async () => {
  const user = await signup(form("change@example.com"));
  const [here, elsewhere, assistant] = [await issueToken(user.id, "session"), await issueToken(user.id, "session"), await issueToken(user.id, "mcp")];
  await expectRefusal(changePassword(user, { current: "wrong", password: "battery staple" }, here.token), "INVALID_INPUT");
  await changePassword(user, { current: "correct horse", password: "battery staple" }, here.token);
  await expectRefusal(login({ email: "change@example.com", password: "correct horse" }), "UNAUTHORIZED");
  expect((await login({ email: "change@example.com", password: "battery staple" })).id).toBe(user.id);
  expect(await Promise.all([here, elsewhere, assistant].map(async (t) => Boolean(await userForToken(t.token))))).toEqual([true, false, true]);
});

test("connected assistants are listed without their token, and only their owner can remove them", async () => {
  const owner = await signup(form("owner@example.com"));
  await issueToken(owner.id, "session");
  const { token } = await issueToken(owner.id, "mcp");
  const list = await listTokens(owner);
  expect(list).toHaveLength(1);
  expect(JSON.stringify(list)).not.toContain(token);
  await expectRefusal(removeToken(await makeUser(), list[0]!.id), "NOT_FOUND");
  await removeToken(owner, list[0]!.id);
  expect(await userForToken(token)).toBeUndefined();
});

test("moving city moves the delivery point, and a far-off location is refused", async () => {
  const user = await makeUser({ city: "Delhi", address: "12 Old Street" });
  expect(await updateProfile(user, { city: "Chennai" })).toMatchObject({ city: "Chennai", lat: 13.069, address: "City centre, Chennai" });
  await expectRefusal(updateProfile(user, { lat: 51.5, lng: -0.12 }), "INVALID_INPUT");
});
