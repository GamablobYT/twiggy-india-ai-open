import { requireUser, route } from "@/core/http";
import { trackOrder } from "@/core/orders";

type Ctx = { params: Promise<{ id: string }> };

export const maxDuration = 300;
/** Close before the host does. The browser reconnects by itself. */
const MAX_OPEN_MS = 280_000;
const CHECK_MS = 2000;

/** Pushes the order each time its status changes, until it is delivered or cancelled. */
export const GET = route(async (req, { params }: Ctx) => {
  const user = await requireUser(req);
  const { id } = await params;
  const first = await trackOrder(user, id);
  const encoder = new TextEncoder();
  const closeAt = Date.now() + MAX_OPEN_MS;

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        let order = first, sent = "";
        while (!req.signal.aborted && Date.now() < closeAt) {
          if (order.status !== sent) {
            controller.enqueue(encoder.encode(`event: order\ndata: ${JSON.stringify(order)}\n\n`));
            sent = order.status;
          }
          if (order.status === "DELIVERED" || order.status === "CANCELLED") break;
          await new Promise((r) => setTimeout(r, CHECK_MS));
          order = await trackOrder(user, id);
        }
        controller.close();
      } catch (e) {
        if (!req.signal.aborted) controller.error(e);
      }
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
});
