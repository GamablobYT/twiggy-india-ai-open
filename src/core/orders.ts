import { and, desc, eq, isNull } from "drizzle-orm";
import { forUpdate, getDb } from "@/db";
import { confirmations, groups, orders, restaurants, type Order, type User } from "@/db/tables";
import { assertCanOrderFrom, cartTotal, cartView, cartWarnings, emptyCart, loadCart, lockCart, type LoadedCart } from "./cart";
import { AppError } from "./errors";
import { travelMinutes } from "./geo";
import { assertSafe, dishFacts } from "./safety";
import type { OrderOutput } from "./schemas";
import { newConfirmationId, newOrderId, sha256 } from "./secrets";
import { getSettings } from "./settings";

export const CONFIRMATION_MINUTES = 10;
/**
 * A second yes that comes faster than this did not come from the user: the
 * assistant answered its own question. An early try changes nothing, so a real
 * yes still works moments later. Measured with Haiku and Sonnet: a model that
 * just carries on needs 0.9 to 1.8 s, and one that asks and gets an instant yes 2.0 to 3.4 s.
 */
export const secondYesWaitMs = () => Number(process.env.SECOND_YES_WAIT_SECONDS ?? 1.9) * 1000;
const hashId = (confirmationId: string) => sha256(confirmationId.trim().toUpperCase());

/** Every rule an order must pass. Runs at preview and again when the order is placed. */
function assertOrderable(cart: LoadedCart) {
  if (!cart.lines.length || !cart.restaurant) throw new AppError("CART_EMPTY", "The cart is empty.");
  assertCanOrderFrom(cart.restaurant, cart.user);
  cart.lines.forEach((l) => assertSafe(l.dish, l.limits));
}

/** Changes if anything the user was shown changes. */
function fingerprint({ user, restaurant, lines, limits }: LoadedCart) {
  return sha256(JSON.stringify([
    restaurant?.id, user.address, user.lat, user.lng, user.budget, limits,
    lines.map((l) => [l.dish.id, l.quantity, l.dish.price, l.friend?.id]),
  ]));
}

function newConfirmation(userId: string, cartHash: string, total: number, level: number, askedAt = new Date()) {
  const id = newConfirmationId();
  const expiresAt = new Date(Date.now() + CONFIRMATION_MINUTES * 60_000);
  return { id, expiresAt, row: { tokenHash: hashId(id), userId, cartHash, total, level, expiresAt, createdAt: askedAt } };
}

export async function previewOrder(user: User, input: { max_total?: number }) {
  return (await getDb()).transaction(async (tx) => {
    await lockCart(tx, user.id);
    const cart = await loadCart(tx, user.id);
    assertOrderable(cart);
    const view = cartView(cart);
    if (input.max_total !== undefined && view.total > input.max_total) {
      throw new AppError("OVER_MAX_TOTAL",
        `The cart costs ₹${view.total}, over the user's limit of ₹${input.max_total}. Change the cart or ask the user.`, { total: view.total });
    }
    // Only the newest preview can be confirmed.
    const [last] = await tx.delete(confirmations).where(and(eq(confirmations.userId, user.id), isNull(confirmations.usedAt))).returning();
    const cartHash = fingerprint(cart);
    // Previewing the same cart again keeps its place, or the second question would never end.
    const asked = last?.level === 2 && last.cartHash === cartHash && last.expiresAt > new Date();
    const c = newConfirmation(user.id, cartHash, view.total, asked ? 2 : 1, asked ? last.createdAt : undefined);
    await tx.insert(confirmations).values(c.row);
    const { serious, notes } = cartWarnings(cart), warnings = [...serious, ...notes];
    const twice = serious.length > 0 && !asked;
    return {
      confirmation_id: c.id, expires_at: c.expiresAt.toISOString(),
      cart: view, total: view.total, eta_minutes: view.eta_minutes!, delivery_address: cart.user.address,
      needs_second_confirmation: twice, warnings,
      next_step: "STOP. Nothing is ordered yet. Show the user the items, total, address and time, and end your turn. " +
        "Call place_order with this confirmation_id only after they reply with a clear yes." +
        (warnings.length ? " Point out the warnings." : "") + (twice ? " The user will be asked a second time before this order goes through." : ""),
    };
  });
}

/**
 * The whole order in about a minute, so every status is seen. Slow kitchens and
 * long rides still take longer. SIM_SLOWDOWN=60 would be close to real time.
 */
function simulate(placedAt: Date, prepMinutes: number, travel: number, slowdown: number) {
  const after = (seconds: number) => new Date(placedAt.getTime() + seconds * slowdown * 1000);
  const between = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));
  const out = 14 + between(prepMinutes, 15, 25);
  return {
    placedAt, acceptedAt: after(6), preparingAt: after(14),
    outForDeliveryAt: after(out), deliveredAt: after(out + between(travel, 15, 25)),
  };
}

/** Finds a confirmation and makes sure it still stands for what is in the cart. */
async function checkConfirmation(tx: Parameters<typeof loadCart>[0], user: User, confirmationId: string) {
  const [c] = await forUpdate(tx.select().from(confirmations)
    .where(and(eq(confirmations.tokenHash, hashId(confirmationId)), eq(confirmations.userId, user.id))));
  if (!c) throw new AppError("INVALID_CONFIRMATION", "That confirmation id is not valid. Call preview_order, show the preview, and get a yes.");
  if (c.usedAt) {
    const [done] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.confirmationId, c.id));
    throw new AppError("CONFIRMATION_USED", done
      ? `This was already ordered as ${done.id}. Do not order it again. Tell the user it is placed.`
      : "That confirmation id was replaced when the user had to be asked again. Nothing was ordered. Call preview_order for a new one.",
      done ? { order_id: done.id } : {});
  }
  if (c.expiresAt <= new Date()) throw new AppError("CONFIRMATION_EXPIRED", "That confirmation has expired. Call preview_order again.");
  const cart = await loadCart(tx, user.id);
  assertOrderable(cart);
  if (fingerprint(cart) !== c.cartHash) {
    throw new AppError("CART_CHANGED", "The cart, prices or address changed after the preview. Call preview_order again.");
  }
  return { c, cart };
}

/** Whether place_order would still accept this confirmation. */
export async function canConfirm(user: User, confirmationId: string): Promise<boolean> {
  try {
    await checkConfirmation(await getDb(), user, confirmationId);
    return true;
  } catch (e) {
    if (e instanceof AppError) return false;
    throw e;
  }
}

export async function placeOrder(user: User, confirmationId: string): Promise<OrderOutput> {
  const { order_slowdown } = await getSettings();
  const result = await (await getDb()).transaction(async (tx) => {
    await lockCart(tx, user.id);
    const { c, cart } = await checkConfirmation(tx, user, confirmationId);
    const warnings = cartWarnings(cart).serious, total = cartTotal(cart);
    const tooSoon = c.level === 2 && Date.now() - c.createdAt.getTime() < secondYesWaitMs();
    if (warnings.length && tooSoon) {
      return { again: { id: confirmationId, expiresAt: c.expiresAt }, warnings, total, tooSoon };
    }
    await tx.update(confirmations).set({ usedAt: new Date() }).where(eq(confirmations.id, c.id));
    if (warnings.length && c.level < 2) {
      const again = newConfirmation(user.id, c.cartHash, total, 2);
      await tx.insert(confirmations).values(again.row);
      return { again, warnings, total, tooSoon };
    }

    const prep = Math.max(...cart.lines.map((l) => l.dish.prepMinutes));
    const travel = travelMinutes(cart.user, cart.restaurant!);
    const [order] = await tx.insert(orders).values({
      id: newOrderId(), userId: user.id, restaurantId: cart.restaurant!.id, confirmationId: c.id,
      items: cart.lines.map((l) => ({ dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, unit_price: l.dish.price, ...dishFacts(l.dish), ...(l.friend && { added_by: l.friend.name }) })),
      total: c.total, address: cart.user.address, etaMinutes: prep + travel, ...simulate(new Date(), prep, travel, Number(order_slowdown)),
    }).returning();
    await emptyCart(tx, user.id);
    if (cart.group) await tx.update(groups).set({ orderId: order!.id }).where(eq(groups.id, cart.group.id));
    return { order: orderView(order!, cart.restaurant!.name) };
  });

  // Reported outside the transaction, because the second confirmation must be saved.
  if (result.again) {
    throw new AppError("RECONFIRMATION_REQUIRED",
      `${result.tooSoon ? "Not ordered. That was too fast for the user to have answered." : "Not ordered yet."} ${result.warnings.join(" ")} ` +
      "STOP: do not call any tool now. End your turn by telling the user this and asking if they still want it. " +
      "Only after they reply yes, call place_order with this confirmation_id.",
      { confirmation_id: result.again.id, expires_at: result.again.expiresAt.toISOString(), total: result.total, warnings: result.warnings });
  }
  return result.order;
}

const STAGES = [
  ["PLACED", "placedAt"], ["ACCEPTED", "acceptedAt"], ["PREPARING", "preparingAt"],
  ["OUT_FOR_DELIVERY", "outForDeliveryAt"], ["DELIVERED", "deliveredAt"],
] as const;

export function orderView(o: Order, restaurantName: string, now = new Date()): OrderOutput {
  const until = o.cancelledAt ?? now;
  const reached = STAGES.filter(([, key]) => o[key] <= until).map(([status, key]) => ({ status, at: o[key].toISOString() }));
  const current = reached.at(-1)?.status ?? "PLACED";
  return {
    order_id: o.id, status: o.cancelledAt ? "CANCELLED" : current,
    restaurant: { restaurant_id: o.restaurantId, name: restaurantName },
    items: o.items, total: o.total, delivery_address: o.address, eta_minutes: o.etaMinutes,
    can_cancel: !o.cancelledAt && !["OUT_FOR_DELIVERY", "DELIVERED"].includes(current),
    timeline: o.cancelledAt ? [...reached, { status: "CANCELLED", at: o.cancelledAt.toISOString() }] : reached,
  };
}

export async function trackOrder(user: User, orderId?: string) {
  const mine = eq(orders.userId, user.id);
  const [row] = await (await getDb()).select().from(orders).innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(orderId ? and(mine, eq(orders.id, orderId.trim().toUpperCase())) : mine).orderBy(desc(orders.placedAt)).limit(1);
  if (!row) throw new AppError("NOT_FOUND", orderId ? `You have no order ${orderId}.` : "You have no orders yet.");
  return orderView(row.orders, row.restaurants.name);
}

export async function listOrders(user: User) {
  const rows = await (await getDb()).select().from(orders).innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(eq(orders.userId, user.id)).orderBy(desc(orders.placedAt)).limit(50);
  return rows.map((r) => orderView(r.orders, r.restaurants.name));
}

export const isOver = (o: OrderOutput) => o.status === "DELIVERED" || o.status === "CANCELLED";
const RECENT_MS = 5 * 60_000;
/** On its way, or finished in the last few minutes. */
export const isRecent = (o: OrderOutput) => !isOver(o) || Date.now() - Date.parse(o.timeline.at(-1)!.at) < RECENT_MS;
/** What an assistant should know without asking: everything on its way, and how the latest one ended if that was today. */
export async function orderNews(user: User) {
  const [latest, ...older] = await listOrders(user);
  const today = latest && (!isOver(latest) || Date.now() - Date.parse(latest.timeline.at(-1)!.at) < 12 * 3_600_000);
  return [...(today ? [latest] : []), ...older.filter((o) => !isOver(o))];
}
export const recentOrders = async (user: User) => (await listOrders(user)).filter(isRecent);

export async function cancelOrder(user: User, orderId: string) {
  return (await getDb()).transaction(async (tx) => {
    const [row] = await forUpdate(tx.select().from(orders).innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(and(eq(orders.userId, user.id), eq(orders.id, orderId.trim().toUpperCase()))), orders);
    if (!row) throw new AppError("NOT_FOUND", `You have no order ${orderId}.`);
    const view = orderView(row.orders, row.restaurants.name);
    if (!view.can_cancel) {
      throw new AppError("NOT_CANCELLABLE", view.status === "CANCELLED"
        ? "This order is already cancelled." : `This order is ${view.status} and can no longer be cancelled.`, { status: view.status });
    }
    const [updated] = await tx.update(orders).set({ cancelledAt: new Date() }).where(eq(orders.id, row.orders.id)).returning();
    return orderView(updated!, row.restaurants.name);
  });
}
