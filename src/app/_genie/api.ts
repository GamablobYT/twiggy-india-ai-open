export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

const UNREACHABLE = "Couldn't reach Twiggy. Check your connection and try again.";

/** Calls our own API and throws the server's message and error code when it refuses. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const ask = () => fetch(path, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await ask()
    // Reading is safe to repeat. A phone that just woke up often fails its first request.
    .catch(async (e) => { if (method !== "GET") throw e; await new Promise((r) => setTimeout(r, 500)); return ask(); })
    // The browser's own words ("Load failed", "Failed to fetch") help nobody.
    .catch(() => { throw new Error(UNREACHABLE); });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? UNREACHABLE), { code: data?.error?.code });
  return data as T;
}
