import { lte, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rateLimits } from "@/db/tables";
import { AppError } from "./errors";
import { sha256 } from "./secrets";

const MINUTE = 60;
export const DAY = 86_400;

/** Any one address, and any one user, over the whole API. Far above real use: these only stop floods. */
export const PER_ADDRESS = 3000;
export const PER_USER = 600;

/**
 * Who is calling, as far as an address can tell. Vercel sets this header itself, so it can't be faked there.
 * One home or phone gets a whole block of IPv6 addresses, so those count by their first half.
 */
export function addressOf(req: Request): string | null {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (!ip) return null;
  if (ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1);
  const [start = ""] = ip.split("::"), groups = start.split(":").filter(Boolean);
  return [...groups, "0", "0", "0", "0"].slice(0, 4).join(":");
}

function refuse(resetsAt: number): never {
  const seconds = Math.max(1, Math.ceil((resetsAt - Date.now()) / 1000));
  const wait = seconds <= MINUTE ? "a minute" : seconds < 5400 ? `${Math.ceil(seconds / 60)} minutes` : `${Math.round(seconds / 3600)} hours`;
  throw new AppError("RATE_LIMITED", `Too many requests. Wait ${wait} and try again.`, { retry_after: seconds });
}

const windows = new Map<string, { count: number; resetsAt: number }>();

/** Counted in this process only, so it costs nothing. For routes that are cheap to answer. */
export function quickLimit(key: string, perMinute: number) {
  const now = Date.now(), current = windows.get(key);
  if (current && current.resetsAt > now) {
    if (++current.count > perMinute) refuse(current.resetsAt);
    return;
  }
  if (windows.size > 10_000) for (const [k, w] of windows) if (w.resetsAt <= now) windows.delete(k);
  windows.set(key, { count: 1, resetsAt: now + MINUTE * 1000 });
}

/** Counted in the database, so every server shares it. For guessing a password, and for calls that cost money. */
export async function sharedLimit(key: string, max: number, seconds = MINUTE) {
  const now = new Date(), db = await getDb();
  const over = lte(rateLimits.resetsAt, now);
  const [row] = await db.insert(rateLimits)
    .values({ key: sha256(key), count: 1, resetsAt: new Date(now.getTime() + seconds * 1000) })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${over} then 1 else ${rateLimits.count} + 1 end`,
        resetsAt: sql`case when ${over} then excluded.resets_at else ${rateLimits.resetsAt} end`,
      },
    }).returning();
  if (row!.count > max) refuse(row!.resetsAt.getTime());
  if (row!.count === 1 && Math.random() < 0.05) await db.delete(rateLimits).where(over);
}

/** A shared limit for one address on one kind of request. */
export const rateLimit = (req: Request, name: string, max: number, seconds = MINUTE) =>
  sharedLimit(`${name}:${seconds}:${addressOf(req) ?? "local"}`, max, seconds);
