import { AsyncLocalStorage } from "node:async_hooks";
import { Server, ServerResponse, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

// Vercel lets a route take a WebSocket through upgradeWebSocket(), but `next dev` and
// `next start` close such connections before any route sees them. This gives the same
// thing to the local server, so the route is the same code in both places.

type Connection = { req: IncomingMessage; socket: Duplex; head: Buffer };
type RequestContext = { upgradeWebSocket: () => Connection };

const CONTEXT = Symbol.for("@vercel/request-context"), PATCHED = Symbol.for("twiggy.websockets");

export function allowWebSockets() {
  const shared = globalThis as Record<symbol, unknown>;
  if (shared[PATCHED]) return;
  shared[PATCHED] = true;
  const current = new AsyncLocalStorage<RequestContext>();
  shared[CONTEXT] = { get: () => current.getStore() };

  const emit = Server.prototype.emit;
  Server.prototype.emit = function (this: Server, event: string, ...args: unknown[]): boolean {
    const [req, socket, head] = args as [IncomingMessage, Duplex, Buffer];
    // Everything else, such as the dev server's own live reload, goes on as before.
    if (event !== "upgrade" || !req.url?.startsWith("/api/")) return emit.call(this, event, ...args);
    let taken = false;
    const res = new ServerResponse(req), end = res.end;
    // A route that refuses answers like any other. One that takes the connection must not write to it here.
    res.end = function (...body: Parameters<typeof end>) {
      if (!taken) {
        res.once("finish", () => socket.end());
        res.assignSocket(socket as Parameters<typeof res.assignSocket>[0]);
      }
      return end.apply(res, body);
    } as typeof end;
    return current.run({ upgradeWebSocket: () => { taken = true; return { req, socket, head }; } }, () => emit.call(this, "request", req, res));
  } as typeof emit;
}
