export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** Calls our own API and throws the server's message and error code when it refuses. */
export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? "Couldn't reach Twiggy. Check your connection and try again."), { code: data?.error?.code });
  return data as T;
}
