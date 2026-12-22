import { and, desc, eq, gt, isNull, ne } from "drizzle-orm";
import type { z } from "zod";
import { getDb } from "@/db";
import { credentials, users, type User } from "@/db/tables";
import { AppError } from "./errors";
import { CITIES, CITY_NAMES, distanceKm, parseCity } from "./geo";
import { DIETS, normalizeAllergens, type Diet } from "./safety";
import type { claimInput, evalInput, loginInput, passwordInput, profileInput, signupInput } from "./schemas";
import { checkPassword, hashPassword, newSecret, sha256 } from "./secrets";

const DAY_MS = 86_400_000;
/** "genie" is the token our own assistant uses for one reply. */
const LIFETIME_DAYS = { session: 14, mcp: 30, genie: 1 } as const;
const MAX_KM_FROM_CENTRE = 40;

const DIET_WORDS: Record<string, Diet> = {
  vegetarian: "veg", "non veg": "nonveg", "non vegetarian": "nonveg", nonvegetarian: "nonveg",
  egg: "eggetarian", eggitarian: "eggetarian",
};

function parseDiet(input: string): Diet {
  const key = input.trim().toLowerCase().replace(/[-_]+/g, " ");
  const diet = DIET_WORDS[key] ?? DIETS.find((d) => d === key);
  if (!diet) throw new AppError("INVALID_INPUT", `diet must be one of ${DIETS.join(", ")}.`);
  return diet;
}

/** Turns profile fields into columns. Fields that were not sent are left out. */
function profileColumns(input: z.output<typeof profileInput>, current?: User) {
  const out: Partial<typeof users.$inferInsert> = {};
  if (input.name) out.name = input.name;
  if (input.diet !== undefined) out.diet = parseDiet(input.diet);
  if (input.allergens !== undefined) out.allergens = normalizeAllergens(input.allergens ?? []);
  if (input.budget !== undefined) out.budget = Math.floor(input.budget ?? 0) || null;

  const city = input.city === undefined ? current?.city : parseCity(input.city);
  if (input.city !== undefined && !city) throw new AppError("INVALID_INPUT", `city must be one of ${CITY_NAMES.join(", ")}.`);
  if (city && city !== current?.city) {
    Object.assign(out, { city, ...CITIES[city as keyof typeof CITIES], address: `City centre, ${city}` });
  }
  if (input.address) out.address = input.address;
  if (input.lat !== undefined && input.lng !== undefined) {
    const point = { lat: input.lat, lng: input.lng };
    if (!city || distanceKm(point, CITIES[city as keyof typeof CITIES]) > MAX_KM_FROM_CENTRE) {
      throw new AppError("INVALID_INPUT", `That location is not in ${city ?? "a city we serve"}.`);
    }
    Object.assign(out, point);
  }
  return out;
}

const DEFAULTS = {
  name: "Guest", city: "Bengaluru", ...CITIES.Bengaluru, address: "City centre, Bengaluru",
  diet: "nonveg" as Diet, allergens: [] as string[], budget: null,
};

export async function issueToken(userId: string, kind: keyof typeof LIFETIME_DAYS) {
  const token = newSecret(kind === "session" ? "ses" : "twg");
  const expiresAt = new Date(Date.now() + LIFETIME_DAYS[kind] * DAY_MS);
  await (await getDb()).insert(credentials).values({ tokenHash: sha256(token), userId, kind, expiresAt });
  return { token, expiresAt };
}

export async function userForToken(token: string): Promise<User | undefined> {
  const [row] = await (await getDb()).select({ user: users }).from(credentials)
    .innerJoin(users, eq(credentials.userId, users.id))
    .where(and(eq(credentials.tokenHash, sha256(token)), gt(credentials.expiresAt, new Date())));
  return row?.user;
}

export async function revokeToken(token: string) {
  await (await getDb()).delete(credentials).where(eq(credentials.tokenHash, sha256(token)));
}

/** The assistants a user has connected. The tokens themselves are not stored, so they cannot be shown again. */
export async function listTokens(user: User) {
  const rows = await (await getDb()).select().from(credentials)
    .where(and(eq(credentials.userId, user.id), eq(credentials.kind, "mcp"), gt(credentials.expiresAt, new Date())))
    .orderBy(desc(credentials.createdAt));
  return rows.map((c) => ({ id: c.id, created_at: c.createdAt.toISOString(), expires_at: c.expiresAt.toISOString() }));
}

export async function removeToken(user: User, id: string) {
  const gone = await (await getDb()).delete(credentials)
    .where(and(eq(credentials.id, id), eq(credentials.userId, user.id), eq(credentials.kind, "mcp"))).returning();
  if (!gone.length) throw new AppError("NOT_FOUND", "That assistant is already disconnected.");
}

export async function signup(input: z.output<typeof signupInput>) {
  const [user] = await (await getDb()).insert(users)
    .values({ ...DEFAULTS, ...profileColumns(input), email: input.email, passwordHash: await hashPassword(input.password) })
    .onConflictDoNothing({ target: users.email }).returning();
  if (!user) throw new AppError("EMAIL_TAKEN", "An account with this email already exists.");
  return user;
}

export async function login(input: z.output<typeof loginInput>) {
  const [user] = await (await getDb()).select().from(users).where(eq(users.email, input.email));
  // Always do the slow check, so timing does not reveal which emails exist.
  const ok = await checkPassword(input.password, user?.passwordHash ?? `${"00".repeat(16)}:${"00".repeat(64)}`);
  if (!user || !ok) throw new AppError("UNAUTHORIZED", "Wrong email or password.");
  return user;
}

/** Gives a guest an email and password. Their orders, chat and limits stay with them. */
export async function claimAccount(user: User, input: z.output<typeof claimInput>) {
  if (user.email) throw new AppError("INVALID_INPUT", "This account already has an email.");
  const db = await getDb();
  if (await db.$count(users, eq(users.email, input.email))) throw new AppError("EMAIL_TAKEN", "An account with this email already exists.");
  const [updated] = await db.update(users)
    .set({ email: input.email, passwordHash: await hashPassword(input.password), ...(input.name ? { name: input.name } : {}) })
    .where(and(eq(users.id, user.id), isNull(users.email))).returning();
  if (!updated) throw new AppError("INVALID_INPUT", "This account already has an email.");
  return updated;
}

/** Also logs out every other browser, in case the old password was known to someone else. */
export async function changePassword(user: User, input: z.output<typeof passwordInput>, currentSession: string) {
  if (!user.passwordHash || !(await checkPassword(input.current, user.passwordHash))) {
    throw new AppError("INVALID_INPUT", "That is not your current password.");
  }
  const passwordHash = await hashPassword(input.password);
  await (await getDb()).transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
    await tx.delete(credentials).where(and(
      eq(credentials.userId, user.id), eq(credentials.kind, "session"), ne(credentials.tokenHash, sha256(currentSession)),
    ));
  });
}

export async function updateProfile(user: User, input: z.output<typeof profileInput>) {
  const set = profileColumns(input, user);
  if (!Object.keys(set).length) return user;
  const [updated] = await (await getDb()).update(users).set(set).where(eq(users.id, user.id)).returning();
  return updated!;
}

/** A user with no email or password, who can never log in again once the session ends. */
export async function createGuest(input: z.output<typeof profileInput>) {
  const [user] = await (await getDb()).insert(users).values({ ...DEFAULTS, ...profileColumns(input) }).returning();
  return user!;
}

/** A fresh user with the given profile, for automated tests. */
export async function createEvalUser(input: z.output<typeof evalInput>) {
  const user = await createGuest({ name: "Eval user", ...input });
  return { user, ...(await issueToken(user.id, "mcp")) };
}

export const profileView = (u: User) => ({
  name: u.name, email: u.email, city: u.city, address: u.address, lat: u.lat, lng: u.lng,
  diet: u.diet, allergens: u.allergens, budget: u.budget,
});
