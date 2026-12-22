import { cookies } from "next/headers";
import { z } from "zod";
import type { User } from "@/db/tables";
import { issueToken, userForToken } from "./accounts";
import { AppError } from "./errors";

const SESSION_COOKIE = "twiggy_session";

export const bearerToken = (req: Request) => /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
export const sessionToken = async () => (await cookies()).get(SESSION_COOKIE)?.value;

export async function startSession(user: User) {
  const { token, expiresAt } = await issueToken(user.id, "session");
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", expires: expiresAt,
  });
}
export const endSession = async () => (await cookies()).delete(SESSION_COOKIE);

/** The signed-in user, from a bearer token or the session cookie. */
export async function requireUser(req: Request): Promise<User> {
  const token = bearerToken(req) ?? (await sessionToken());
  const user = token && (await userForToken(token));
  if (!user) throw new AppError("UNAUTHORIZED", "Sign in, or send a valid bearer token.");
  return user;
}

/** For account settings. An assistant's token may order food, but never change how its owner logs in. */
export async function requireSession(): Promise<{ user: User; token: string }> {
  const token = await sessionToken();
  const user = token && (await userForToken(token));
  if (!user) throw new AppError("UNAUTHORIZED", "Log in to change your account.");
  return { user, token };
}

export async function readBody<S extends z.ZodType>(req: Request, schema: S): Promise<z.output<S>> {
  const body = await req.json().catch(() => {
    throw new AppError("INVALID_INPUT", "The body must be JSON.");
  });
  return schema.parse(body);
}

/** Query strings are text, so numbers and booleans are converted before checking. */
export function readQuery<S extends z.ZodType>(req: Request, schema: S): z.output<S> {
  const raw = Object.fromEntries(new URL(req.url).searchParams);
  return schema.parse(Object.fromEntries(Object.entries(raw).map(([k, v]) => {
    if (v === "true" || v === "false") return [k, v === "true"];
    return [k, k !== "query" && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v];
  })));
}

/** Our own rules are already written for people. The library's messages need the field name. */
const explain = (e: z.ZodError) =>
  [...new Set(e.issues.map((i) => (i.code === "custom" ? i.message : `${i.path.join(".") || "body"}: ${i.message}`)))].join(" ");

/** Runs a route handler and turns refusals into JSON errors. */
export function route<A extends unknown[]>(handler: (req: Request, ...args: A) => Promise<unknown>) {
  return async (req: Request, ...args: A): Promise<Response> => {
    try {
      const data = await handler(req, ...args);
      return data instanceof Response ? data : Response.json(data);
    } catch (e) {
      const error = e instanceof z.ZodError ? new AppError("INVALID_INPUT", explain(e)) : e;
      if (error instanceof AppError) return Response.json(error, { status: error.status });
      console.error(e);
      return Response.json({ error: { code: "INTERNAL", message: "Something went wrong." } }, { status: 500 });
    }
  };
}

const hits = new Map<string, number[]>();

/** Per-process limit. It slows down guessing and floods, but instances do not share counts. */
export function rateLimit(req: Request, name: string, perMinute: number) {
  const key = `${name}:${req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local"}`;
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((t) => t > now - 60_000);
  if (recent.length >= perMinute) throw new AppError("RATE_LIMITED", "Too many requests. Wait a minute and try again.");
  if (hits.size > 10_000) hits.clear();
  hits.set(key, [...recent, now]);
}
