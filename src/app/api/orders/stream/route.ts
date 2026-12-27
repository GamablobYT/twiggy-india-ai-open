import { requireUser, route } from "@/core/http";
import { quickLimit } from "@/core/limits";
import { isOver, recentOrders } from "@/core/orders";

export const maxDuration = 300;
/** Close before the host does. The browser reconnects by itself. */
const MAX_OPEN_MS = 280_000;
const CHECK_MS = 1000;

/**
 * Pushes each of the user's orders when its status changes, until none is on its way.
 * One stream for all of them, because browsers only allow a few open connections.
 */
export const GET = route(async (req) => {
  const user = await requireUser(req);
  quickLimit(`stream:${user.id}`, 20);
  const first = await recentOrders(user);
  const encoder = new TextEncoder();
  const closeAt = Date.now() + MAX_OPEN_MS;

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const sent = new Map<string, string>();
        for (let orders = first; !req.signal.aborted; orders = await recentOrders(user)) {
          for (const order of orders) {
            if (sent.get(order.order_id) === order.status) continue;
            controller.enqueue(encoder.encode(`event: order\ndata: ${JSON.stringify(order)}\n\n`));
            sent.set(order.order_id, order.status);
          }
          if (orders.every(isOver) || Date.now() > closeAt) break;
          await new Promise((r) => setTimeout(r, CHECK_MS));
        }
        controller.close();
      } catch (e) {
        if (!req.signal.aborted) controller.error(e);
      }
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
});
