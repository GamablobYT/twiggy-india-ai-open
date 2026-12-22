import { readBody, requireUser, route } from "@/core/http";
import { listOrders, placeOrder } from "@/core/orders";
import { placeInput } from "@/core/schemas";

export const GET = route(async (req) => ({ orders: await listOrders(await requireUser(req)) }));
export const POST = route(async (req) =>
  placeOrder(await requireUser(req), (await readBody(req, placeInput)).confirmation_id));
