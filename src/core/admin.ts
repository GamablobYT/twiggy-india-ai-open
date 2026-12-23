import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { AppError } from "./errors";
import { sha256 } from "./secrets";

// The dev panel is for the owner alone. ADMIN_PASSWORD opens it. Without one it is
// open on a developer's machine and does not exist anywhere else.

const COOKIE = "twiggy_admin";
const HOURS = 12;

const password = () => process.env.ADMIN_PASSWORD?.trim() || null;
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
/** Signed with the password, so changing it ends every session. */
const sign = (expires: string, key: string) => createHmac("sha256", key).update(`twiggy admin until ${expires}`).digest("base64url");

export function adminCookie(key: string, now = Date.now()) {
  const expires = String(now + HOURS * 3_600_000);
  return `${expires}.${sign(expires, key)}`;
}

export function isAdminCookie(cookie: string | undefined, key: string, now = Date.now()) {
  const [expires = "", signature = ""] = cookie?.split(".") ?? [];
  return same(signature, sign(expires, key)) && Number(expires) > now;
}

export async function adminAccess(): Promise<"open" | "locked" | "none"> {
  const key = password();
  if (!key) return process.env.NODE_ENV === "development" ? "open" : "none";
  return isAdminCookie((await cookies()).get(COOKIE)?.value, key) ? "open" : "locked";
}

export async function requireAdmin() {
  const access = await adminAccess();
  if (access === "none") throw new AppError("NOT_FOUND", "There is nothing here.");
  if (access === "locked") throw new AppError("UNAUTHORIZED", "Enter the admin password first.");
}

export async function adminLogin(attempt: string) {
  const key = password();
  if (!key) throw new AppError("NOT_FOUND", "There is nothing here.");
  if (!same(attempt, key)) throw new AppError("UNAUTHORIZED", "That's not the admin password.");
  (await cookies()).set(COOKIE, adminCookie(key), {
    httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: "/", maxAge: HOURS * 3600,
  });
}
export const adminLogout = async () => (await cookies()).delete(COOKIE);
