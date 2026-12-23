import { z } from "zod";
import { viewCart } from "@/core/cart";
import { endGroup, hostGroup, openGroup, removeFriendDish, startGroup } from "@/core/group";
import { readBody, requireUser, route } from "@/core/http";
import type { User } from "@/db/tables";

/** Friends change the host's cart, so both always travel together. */
const both = async (user: User, group: Awaited<ReturnType<typeof hostGroup>>) => ({ group, cart: await viewCart(user) });

const change = z.union([z.object({ open: z.boolean() }), z.object({ remove: z.object({ member_id: z.string().max(60), dish_id: z.string().max(20) }) })]);

export const GET = route(async (req) => {
  const user = await requireUser(req);
  return both(user, await hostGroup(user));
});
export const POST = route(async (req) => {
  const user = await requireUser(req);
  return both(user, await startGroup(user));
});
export const PATCH = route(async (req) => {
  const user = await requireUser(req), body = await readBody(req, change);
  return both(user, "open" in body ? await openGroup(user, body.open) : await removeFriendDish(user, body.remove));
});
export const DELETE = route(async (req) => {
  const user = await requireUser(req);
  return both(user, await endGroup(user));
});
