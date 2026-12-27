import { globSync, readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createEvalUser } from "@/core/accounts";
import { AppError } from "@/core/errors";
import { route } from "@/core/http";
import { addressOf, DAY, PER_ADDRESS, PER_USER, quickLimit, rateLimit, sharedLimit } from "@/core/limits";
import { getDb } from "@/db";
import { rateLimits } from "@/db/tables";
import { POST } from "@/mcp/http";
import { expectRefusal, freshDb } from "./helpers";

beforeAll(async () => { await freshDb(); });
afterEach(() => { vi.useRealTimers(); });

const from = (address: string | null, init: RequestInit = {}) =>
  new Request("http://twiggy.test/mcp", { ...init, headers: { ...init.headers, ...(address ? { "x-forwarded-for": address } : {}) } });
/** Moves the clock on without holding up the database's own timers. */
const later = (ms: number) => { vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms }); };

describe("the address a limit counts by", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"], ["203.0.113.7, 10.0.0.1", "203.0.113.7"], ["::ffff:203.0.113.7", "203.0.113.7"],
    ["2401:4900:1c5a:9d00:aaaa:bbbb:cccc:dddd", "2401:4900:1c5a:9d00"], ["2401:4900::1", "2401:4900:0:0"], ["::1", "0:0:0:0"], [null, null],
  ])("%s counts as %s", (sent, counted) => expect(addressOf(from(sent))).toBe(counted));
});

describe("the shared limit", () => {
  it("lets exactly the allowed number through, even all at once", async () => {
    const tries = await Promise.allSettled(Array.from({ length: 12 }, () => sharedLimit("burst", 5)));
    expect(tries.filter((t) => t.status === "fulfilled")).toHaveLength(5);
    const refused = tries.flatMap((t) => (t.status === "rejected" ? [t.reason] : []));
    expect(refused.map((e) => [e.code, e.status])).toEqual(Array.from({ length: 7 }, () => ["RATE_LIMITED", 429]));
  });

  it("opens again when the time is up, and says how long that is", async () => {
    await sharedLimit("again", 1, DAY);
    const refused = await expectRefusal(sharedLimit("again", 1, DAY), "RATE_LIMITED");
    expect(refused.message).toContain("Wait 24 hours");
    expect(refused.details.retry_after).toBeGreaterThan(DAY - 60);
    later((DAY - 60) * 1000);
    await expectRefusal(sharedLimit("again", 1, DAY), "RATE_LIMITED");
    later(61_000);
    await sharedLimit("again", 1, DAY);
    await expectRefusal(sharedLimit("again", 1, DAY), "RATE_LIMITED");
  });

  it("counts each address, each kind of request and each length of time apart", async () => {
    await rateLimit(from("203.0.113.1"), "chat", 1);
    await expectRefusal(rateLimit(from("203.0.113.1"), "chat", 1), "RATE_LIMITED");
    await rateLimit(from("203.0.113.2"), "chat", 1);
    await rateLimit(from("203.0.113.1"), "login", 1);
    await rateLimit(from("203.0.113.1"), "chat", 1, DAY);
  });

  it("stores no address and no email", async () => {
    await rateLimit(from("198.51.100.23"), "chat", 5);
    await sharedLimit("login:asha@example.com", 5);
    const rows = await (await getDb()).select().from(rateLimits);
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) expect(row.key).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("the limit on every route", () => {
  it("answers 429 with the seconds to wait", async () => {
    const handler = route(async () => ({ ok: true }));
    for (let i = 0; i < PER_ADDRESS; i++) quickLimit("address:203.0.113.50", PER_ADDRESS);
    const res = await handler(from("203.0.113.50"));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await res.json()).error.code).toBe("RATE_LIMITED");
    expect((await handler(from("203.0.113.51"))).status).toBe(200);
  });

  it("covers every handler in the app", () => {
    const files = globSync("src/app/**/route.ts");
    expect(files.length).toBeGreaterThan(25);
    for (const file of files) {
      const code = readFileSync(file, "utf8");
      if (code.includes('from "@/mcp/http"')) continue; // tested below
      for (const [line] of code.matchAll(/^export (?:const|async function|function) (?:GET|POST|PUT|PATCH|DELETE)\b.*$/gm)) expect(line, file).toContain("= route(");
      for (const [line] of code.matchAll(/^.*\b(?:rateLimit|sharedLimit)\(.*$/gm)) expect(line, file).toContain("await ");
    }
  });
});

describe("the limit on the MCP server", () => {
  const ask = (token: string, address: string | null = null) => POST(from(address, {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
  }));

  it("holds back one user without touching another", async () => {
    const [busy, quiet] = [await createEvalUser({}), await createEvalUser({})];
    expect((await ask(busy.token)).status).toBe(200);
    for (let i = 1; i < PER_USER; i++) quickLimit(`user:${busy.user.id}`, PER_USER);
    const refused = await ask(busy.token);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({ jsonrpc: "2.0", error: { message: expect.stringContaining("Too many requests") } });
    expect((await ask(quiet.token)).status).toBe(200);
    later(61_000);
    expect((await ask(busy.token)).status).toBe(200);
  });

  it("holds back an address that floods it with made-up tokens", async () => {
    expect((await ask("twg_wrong", "203.0.113.60")).status).toBe(401);
    for (let i = 1; i < PER_ADDRESS; i++) quickLimit("address:203.0.113.60", PER_ADDRESS);
    expect((await ask("twg_wrong", "203.0.113.60")).status).toBe(429);
  });

  it("has no shared address limit for Genie, whose calls come from inside the server", async () => {
    for (let i = 0; i < PER_ADDRESS; i++) quickLimit("address:null", PER_ADDRESS);
    expect((await ask((await createEvalUser({})).token)).status).toBe(200);
  });
});

it("a refusal is an AppError like any other", () => {
  quickLimit("one", 1);
  expect(() => quickLimit("one", 1)).toThrow(AppError);
});
