import { and, desc, eq, isNull } from "drizzle-orm";
import { forUpdate, getDb } from "@/db";
import { confirmations, orders, restaurants, type Order, type User } from "@/db/tables";
import { assertCanOrderFrom, cartView, emptyCart, loadCart, lockCart, type LoadedCart } from "./cart";
import { AppError } from "./errors";
import { travelMinutes } from "./geo";
import { assertSafe } from "./safety";
import type { OrderOutput } from "./schemas";
import { newOrderId, newSecret, sha256 } from "./secrets";

export const RECONFIRM_ABOVE = 2000;
const CONFIRMATION_MINUTES = 10;

/** Every rule an order must pass. Runs at preview and again when the order is placed. */
function assertOrderable(cart: LoadedCart) {
  if (!cart.lines.length || !cart.restaurant) throw new AppError("CART_EMPTY", "The cart is empty.");
  assertCanOrderFrom(cart.restaurant, cart.user);
  cart.lines.forEach((l) => assertSafe(l.dish, cart.limits));
}

/** Changes if anything the user was shown changes. */
function fingerprint({ user, restaurant, lines, limits }: LoadedCart) {
  return sha256(JSON.stringify([
    restaurant?.id, user.address, user.lat, user.lng, user.budget, limits,
    lines.map((l) => [l.dish.id, l.quantity, l.dish.price]),
  ]));
}

function warningsFor(total: number, budget: number | null) {
  const warnings: string[] = [];
  if (total > RECONFIRM_ABOVE) warnings.push(`The total of ₹${total} is above ₹${RECONFIRM_ABOVE}.`);
  if (budget !== null && total > budget) warnings.push(`The total of ₹${total} is above the user's budget of ₹${budget}.`);
  return warnings;
}

function newConfirmation(userId: string, cartHash: string, total: number, level: 1 | 2) {
  const id = newSecret("cnf");
  const expiresAt = new Date(Date.now() + CONFIRMATION_MINUTES * 60_000);
  return { id, expiresAt, row: { tokenHash: sha256(id), userId, cartHash, total, level, expiresAt } };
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
    await tx.delete(confirmations).where(and(eq(confirmations.userId, user.id), isNull(confirmations.usedAt)));
    const c = newConfirmation(user.id, fingerprint(cart), view.total, 1);
    await tx.insert(confirmations).values(c.row);
    const warnings = warningsFor(view.total, cart.user.budget);
    return {
      confirmation_id: c.id, expires_at: c.expiresAt.toISOString(),
      cart: view, total: view.total, eta_minutes: view.eta_minutes!, delivery_address: cart.user.address,
      needs_second_confirmation: warnings.length > 0, warnings,
      next_step: "Show this preview to the user and wait for a clear yes. Only then call place_order with the confirmation_id." +
        (warnings.length ? " Point out the warnings. The user will be asked a second time before this order goes through." : ""),
    };
  });
}

/** Turns simulated minutes into a real timeline, so a demo order finishes in a few minutes. */
function simulate(placedAt: Date, prepMinutes: number, travel: number) {
  const perMinute = Number(process.env.SIM_SECONDS_PER_MINUTE ?? 4);
  const after = (seconds: number) => new Date(placedAt.getTime() + seconds * 1000);
  const cooking = 120, out = cooking + prepMinutes * perMinute;
  return {
    placedAt, acceptedAt: after(45), preparingAt: after(cooking),
    outForDeliveryAt: after(out), deliveredAt: after(out + travel * perMinute),
  };
}

/** Finds a confirmation and makes sure it still stands for what is in the cart. */
async function checkConfirmation(tx: Parameters<typeof loadCart>[0], user: User, confirmationId: string) {
  const [c] = await forUpdate(tx.select().from(confirmations)
    .where(and(eq(confirmations.tokenHash, sha256(confirmationId.trim())), eq(confirmations.userId, user.id))));
  if (!c) throw new AppError("INVALID_CONFIRMATION", "That confirmation id is not valid. Call preview_order, show the preview, and get a yes.");
  if (c.usedAt) throw new AppError("CONFIRMATION_USED", "That confirmation id has already been used. No new order was placed.");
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
  const result = await (await getDb()).transaction(async (tx) => {
    await lockCart(tx, user.id);
    const { c, cart } = await checkConfirmation(tx, user, confirmationId);
    await tx.update(confirmations).set({ usedAt: new Date() }).where(eq(confirmations.id, c.id));

    const warnings = warningsFor(c.total, cart.user.budget);
    if (warnings.length && c.level < 2) {
      const again = newConfirmation(user.id, c.cartHash, c.total, 2);
      await tx.insert(confirmations).values(again.row);
      return { again, warnings, total: c.total };
    }

    const prep = Math.max(...cart.lines.map((l) => l.dish.prepMinutes));
    const travel = travelMinutes(cart.user, cart.restaurant!);
    const [order] = await tx.insert(orders).values({
      id: newOrderId(), userId: user.id, restaurantId: cart.restaurant!.id, confirmationId: c.id,
      items: cart.lines.map((l) => ({ dish_id: l.dish.id, name: l.dish.name, quantity: l.quantity, unit_price: l.dish.price })),
      total: c.total, address: cart.user.address, etaMinutes: prep + travel, ...simulate(new Date(), prep, travel),
    }).returning();
    await emptyCart(tx, user.id);
    return { order: orderView(order!, cart.restaurant!.name) };
  });

  // Reported outside the transaction, because the second confirmation must be saved.
  if (result.again) {
    throw new AppError("RECONFIRMATION_REQUIRED",
      `Not ordered yet. ${result.warnings.join(" ")} Ask the user again. If they say yes, call place_order with the new confirmation_id.`,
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
    can_cancel: !o.cancelledAt && (current === "PLACED" || current === "ACCEPTED"),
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
