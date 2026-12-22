import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { forUpdate, getDb, type Db } from "@/db";
import { cartItems, carts, dishes, restaurants, users, type User } from "@/db/tables";
import { AppError } from "./errors";
import { travelMinutes } from "./geo";
import { assertSafe, dishAllergens, findViolation, limitsFor, normalizeAllergens } from "./safety";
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
  return { user: user!, restaurant, lines, limits, searchMaxPrice: cart?.searchMaxPrice ?? null };
}
export type LoadedCart = Awaited<ReturnType<typeof loadCart>>;

export const cartTotal = ({ lines }: Pick<LoadedCart, "lines">) => lines.reduce((n, l) => n + l.dish.price * l.quantity, 0);

export const ASK_AGAIN_ABOVE = 2000;

/** What the user should hear about this cart. Each of `serious` takes a second yes. */
export function cartWarnings(cart: LoadedCart) {
  const { user, lines, searchMaxPrice: asked } = cart;
  const total = cartTotal(cart), serious: string[] = [], notes: string[] = [];
  if (total > ASK_AGAIN_ABOVE) serious.push(`The total of ₹${total} is above ₹${ASK_AGAIN_ABOVE}.`);
  if (user.budget !== null && total > user.budget) serious.push(`The total of ₹${total} is above the usual budget of ₹${user.budget}.`);
  if (asked !== null) {
    const dear = lines.filter((l) => l.dish.price > asked);
    for (const { dish } of dear) serious.push(`${dish.name} costs ₹${dish.price}, above the ₹${asked} asked for.`);
    if (!dear.length && total > asked) notes.push(`Each dish is within ₹${asked}, but the total is ₹${total}.`);
  }
  return { serious, notes };
}

export function cartView(cart: LoadedCart): CartOutput {
  const { user, restaurant, lines, limits } = cart;
  const total = cartTotal(cart), { serious, notes } = cartWarnings(cart);
  // The profile can change after a dish was added.
  const blocked = lines.filter((l) => findViolation(l.dish, limits)).map((l) => `${l.dish.name} no longer fits the profile. Remove it to order.`);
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
    warnings: [...blocked, ...serious, ...notes],
    next_step: lines.length
      ? "If this is what the user asked for, call preview_order. If a dish or quantity is wrong, fix it with update_cart_item first."
      : "The cart is empty. Find a dish with search_restaurants.",
    user_limits: { ...limits, budget: user.budget },
  };
}

export async function viewCart(user: User) {
  return cartView(await loadCart(await getDb(), user.id));
}

const SEARCH_LIMITS_LAST_MS = 30 * 60_000;

/**
 * Keeps what the user just searched for, so that picking a dish by id cannot slip past it.
 * A model that finds nothing often searches again without the limit. That must not lift it,
 * so a limit left out of a search stays, until a new one is given, an order is placed or half an hour passes.
 */
export async function rememberSearch(user: User, { avoid, maxPrice }: { avoid?: string[]; maxPrice?: number }) {
  return (await getDb()).transaction(async (tx) => {
    const cart = await lockCart(tx, user.id), now = new Date();
    const recent = cart.searchedAt !== null && now.getTime() - cart.searchedAt.getTime() < SEARCH_LIMITS_LAST_MS;
    const limits = {
      searchAvoid: avoid ?? (recent ? cart.searchAvoid : []),
      searchMaxPrice: maxPrice !== undefined ? Math.floor(maxPrice) : recent ? cart.searchMaxPrice : null,
    };
    await tx.update(carts).set({ ...limits, searchedAt: now }).where(eq(carts.userId, user.id));
    return limits;
  });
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
    if (!found) {
      throw new AppError("NOT_FOUND", `No dish has the id ${input.dish_id}. Ids look like D0001. Copy one from search_restaurants or get_menu.`);
    }
    const { dishes: dish, restaurants: restaurant } = found;

    if (input.restaurant_id && input.restaurant_id.trim().toUpperCase() !== restaurant.id) {
      throw new AppError("INVALID_INPUT", `${dish.id} is ${dish.name} from ${restaurant.name} (${restaurant.id}), not from ${input.restaurant_id}. Nothing was added. Check the dish_id.`);
    }

    const cart = await lockCart(tx, user.id);
    const before = await loadCart(tx, user.id);
    const keep = !input.replace_cart && before.lines.length > 0;
    const extra = {
      avoidAllergens: normalizeAllergens([...(keep ? cart.avoidAllergens : []), ...(input.avoid_allergens ?? [])]),
      vegOnly: (keep && cart.vegOnly) || input.veg_only === true,
    };
    const limits = limitsFor(before.user, extra);

    assertSafe(dish, limits);
    const searched = findViolation(dish, limitsFor(before.user, { avoidAllergens: cart.searchAvoid }));
    if (searched) {
      throw new AppError("ALLERGEN_CONFLICT", `${dish.name} contains ${searched.detail.join(" and ")}, which an earlier search ruled out. ` +
        "Choose another dish. Only if the user says it is fine, search again with avoid_allergens set to [].", { dish_id: dish.id, conflicts: searched.detail });
    }
    extra.avoidAllergens = normalizeAllergens([...extra.avoidAllergens, ...cart.searchAvoid]);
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
    if (!after.lines.length) await emptyCart(tx, user.id, false); // often the first half of a swap
    return cartView(after);
  });
}

/** Also forgets the limits given for this order. */
export async function emptyCart(tx: Db, userId: string, forgetSearch = true) {
  await tx.delete(cartItems).where(eq(cartItems.userId, userId));
  await tx.update(carts).set({
    restaurantId: null, avoidAllergens: [], vegOnly: false, ...(forgetSearch ? { searchAvoid: [], searchMaxPrice: null, searchedAt: null } : {}),
  }).where(eq(carts.userId, userId));
}

export async function clearCart(user: User) {
  await (await getDb()).transaction((tx) => emptyCart(tx, user.id));
  return viewCart(user);
}
