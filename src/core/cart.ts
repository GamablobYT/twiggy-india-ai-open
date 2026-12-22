import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { forUpdate, getDb, type Db } from "@/db";
import { cartItems, carts, dishes, restaurants, users, type User } from "@/db/tables";
import { AppError } from "./errors";
import { travelMinutes } from "./geo";
import { assertSafe, dishAllergens, limitsFor, normalizeAllergens } from "./safety";
import type { CartOutput, addToCartInput, updateCartInput } from "./schemas";

const MAX_PER_DISH = 50;

/** Creates the cart row if needed and locks it, so changes to one cart happen in turn. */
export async function lockCart(tx: Db, userId: string) {
  await tx.insert(carts).values({ userId, avoidAllergens: [] }).onConflictDoNothing();
  const [cart] = await forUpdate(tx.select().from(carts).where(eq(carts.userId, userId)));
  return cart!;
}

/** Reads the cart straight from the database, with the dishes as they are now. */
export async function loadCart(tx: Db, userId: string) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId));
  const [restaurant] = cart?.restaurantId
    ? await tx.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId)) : [];
  const lines = await tx.select({ dish: dishes, quantity: cartItems.quantity }).from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id)).where(eq(cartItems.userId, userId)).orderBy(dishes.id);
  const limits = limitsFor(user!, { avoidAllergens: cart?.avoidAllergens, vegOnly: cart?.vegOnly });
  return { user: user!, restaurant, lines, limits };
}
export type LoadedCart = Awaited<ReturnType<typeof loadCart>>;

export function cartView({ user, restaurant, lines, limits }: LoadedCart): CartOutput {
  const total = lines.reduce((n, l) => n + l.dish.price * l.quantity, 0);
  return {
    restaurant: restaurant && lines.length
      ? { restaurant_id: restaurant.id, name: restaurant.name, is_open: restaurant.isOpen } : null,
    items: lines.map(({ dish, quantity }) => ({
      dish_id: dish.id, name: dish.name, quantity, unit_price: dish.price, line_total: dish.price * quantity,
      veg_type: dish.vegType, spice_level: dish.spiceLevel, allergens: dishAllergens(dish),
    })),
    item_count: lines.reduce((n, l) => n + l.quantity, 0),
    total,
    // Dishes cook at the same time, so the slowest one decides.
    eta_minutes: restaurant && lines.length
      ? Math.max(...lines.map((l) => l.dish.prepMinutes)) + travelMinutes(user, restaurant) : null,
    over_budget: user.budget !== null && total > user.budget,
    user_limits: { ...limits, budget: user.budget },
  };
}

export async function viewCart(user: User) {
  return cartView(await loadCart(await getDb(), user.id));
}

/** Checks that apply to the restaurant whenever something is added or ordered. */
export function assertCanOrderFrom(restaurant: typeof restaurants.$inferSelect, user: User) {
  if (restaurant.city !== user.city) {
    throw new AppError("OUT_OF_AREA", `${restaurant.name} is in ${restaurant.city} and does not deliver to ${user.city}.`);
  }
  if (!restaurant.isOpen) {
    throw new AppError("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders.`);
  }
}

export async function addToCart(user: User, input: z.output<typeof addToCartInput>) {
  const dishId = input.dish_id.trim().toUpperCase();
  return (await getDb()).transaction(async (tx) => {
    const [found] = await tx.select().from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id)).where(eq(dishes.id, dishId));
    if (!found) throw new AppError("NOT_FOUND", `No dish has the id ${input.dish_id}.`);
    const { dishes: dish, restaurants: restaurant } = found;

    const cart = await lockCart(tx, user.id);
    const before = await loadCart(tx, user.id);
    const keep = !input.replace_cart && before.lines.length > 0;
    const extra = {
      avoidAllergens: normalizeAllergens([...(keep ? cart.avoidAllergens : []), ...(input.avoid_allergens ?? [])]),
      vegOnly: (keep && cart.vegOnly) || input.veg_only === true,
    };
    const limits = limitsFor(before.user, extra);

    assertSafe(dish, limits);
    assertCanOrderFrom(restaurant, before.user);
    if (keep) {
      if (cart.restaurantId !== restaurant.id) {
        throw new AppError("CART_RESTAURANT_CONFLICT",
          `The cart already has food from ${before.restaurant?.name}. One order is from one restaurant. Ask the user before using replace_cart.`,
          { cart_restaurant_id: cart.restaurantId });
      }
      // New limits also apply to what is already in the cart.
      before.lines.forEach((l) => assertSafe(l.dish, limits));
    } else {
      await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
    }

    const quantity = input.quantity + (keep ? before.lines.find((l) => l.dish.id === dish.id)?.quantity ?? 0 : 0);
    if (quantity > MAX_PER_DISH) throw new AppError("INVALID_INPUT", `The most of one dish is ${MAX_PER_DISH}.`);
    await tx.update(carts).set({ restaurantId: restaurant.id, ...extra }).where(eq(carts.userId, user.id));
    await tx.insert(cartItems).values({ userId: user.id, dishId: dish.id, quantity })
      .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity } });
    return cartView(await loadCart(tx, user.id));
  });
}

export async function updateCartItem(user: User, input: z.output<typeof updateCartInput>) {
  const line = and(eq(cartItems.userId, user.id), eq(cartItems.dishId, input.dish_id.trim().toUpperCase()));
  return (await getDb()).transaction(async (tx) => {
    await lockCart(tx, user.id);
    const changed = input.quantity === 0
      ? await tx.delete(cartItems).where(line).returning()
      : await tx.update(cartItems).set({ quantity: input.quantity }).where(line).returning();
    if (!changed.length) throw new AppError("NOT_FOUND", `${input.dish_id} is not in the cart.`);
    const after = await loadCart(tx, user.id);
    if (!after.lines.length) await emptyCart(tx, user.id);
    return cartView(after);
  });
}

export async function emptyCart(tx: Db, userId: string) {
  await tx.delete(cartItems).where(eq(cartItems.userId, userId));
  await tx.update(carts).set({ restaurantId: null, avoidAllergens: [], vegOnly: false }).where(eq(carts.userId, userId));
}

export async function clearCart(user: User) {
  await (await getDb()).transaction((tx) => emptyCart(tx, user.id));
  return viewCart(user);
}
