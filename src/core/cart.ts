import { and, eq, isNull } from "drizzle-orm";
import type { z } from "zod";
import { forUpdate, getDb, type Db } from "@/db";
import { cartItems, carts, dishes, groupItems, groupMembers, groups, restaurants, users, type Group, type User } from "@/db/tables";
import { AppError } from "./errors";
import { travelMinutes } from "./geo";
import { assertSafe, dishFacts, findViolation, limitsFor, normalizeAllergens } from "./safety";
import type { CartOutput, addToCartInput, updateCartInput } from "./schemas";

const MAX_PER_DISH = 50;

/** Creates the cart row if needed and locks it, so changes to one cart happen in turn. */
export async function lockCart(tx: Db, userId: string) {
  await tx.insert(carts).values({ userId, avoidAllergens: [] }).onConflictDoNothing();
  const [cart] = await forUpdate(tx.select().from(carts).where(eq(carts.userId, userId)));
  return cart!;
}

/** A forgotten link should not let people add to tomorrow's cart. */
const JOIN_HOURS = 3;
export const canStillAdd = (g: Group) => !g.lockedAt && Date.now() - g.createdAt.getTime() <= JOIN_HOURS * 3_600_000;

/** Reads the cart straight from the database, with the dishes as they are now. */
export async function loadCart(tx: Db, userId: string) {
  const [user] = await tx.select().from(users).where(eq(users.id, userId));
  const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId));
  const [group] = await tx.select().from(groups).where(and(eq(groups.hostId, userId), isNull(groups.orderId), isNull(groups.endedAt)));
  const restaurantId = cart?.restaurantId ?? group?.restaurantId;
  const [restaurant] = restaurantId ? await tx.select().from(restaurants).where(eq(restaurants.id, restaurantId)) : [];
  const own = await tx.select({ dish: dishes, quantity: cartItems.quantity }).from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id)).where(eq(cartItems.userId, userId)).orderBy(dishes.id);
  const limits = limitsFor(user!, { avoidAllergens: cart?.avoidAllergens, vegOnly: cart?.vegOnly });
  // In a group order everyone is held to their own limits, for the dishes they added themselves.
  const friends = !group ? [] : await tx.select({ dish: dishes, quantity: groupItems.quantity, friend: groupMembers }).from(groupItems)
    .innerJoin(groupMembers, eq(groupItems.memberId, groupMembers.id)).innerJoin(dishes, eq(groupItems.dishId, dishes.id))
    .where(eq(groupMembers.groupId, group.id)).orderBy(groupMembers.createdAt, dishes.id);
  const choosing = !group || !canStillAdd(group) ? [] : await tx.select({ name: groupMembers.name }).from(groupMembers)
    .where(and(eq(groupMembers.groupId, group.id), isNull(groupMembers.doneAt))).orderBy(groupMembers.createdAt);
  const lines = [
    ...own.map((l) => ({ ...l, limits, friend: null })),
    ...friends.map((l) => ({ ...l, limits: limitsFor(l.friend) })),
  ];
  return { user: user!, restaurant, group, choosing: choosing.map((m) => m.name), lines, limits, searchMaxPrice: cart?.searchMaxPrice ?? null };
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
    const own = lines.filter((l) => !l.friend), spent = cartTotal({ lines: own }); // friends never heard about this limit
    const dear = own.filter((l) => l.dish.price > asked);
    for (const { dish } of dear) serious.push(`${dish.name} costs ₹${dish.price}, above the ₹${asked} asked for.`);
    if (!dear.length && spent > asked) notes.push(`Each dish is within ₹${asked}, but the total is ₹${spent}.`);
  }
  const { choosing } = cart;
  if (choosing.length) notes.push(`${choosing.join(", ")} ${choosing.length > 1 ? "are" : "is"} still choosing dishes.`);
  return { serious, notes };
}

export function cartView(cart: LoadedCart): CartOutput {
  const { user, restaurant, lines, limits } = cart;
  const total = cartTotal(cart), { serious, notes } = cartWarnings(cart);
  // The profile can change after a dish was added.
  const blocked = lines.filter((l) => findViolation(l.dish, l.limits)).map((l) => `${l.dish.name} no longer fits ${l.friend ? `${l.friend.name}'s limits` : "the profile"}. Remove it to order.`);
  return {
    restaurant: restaurant && lines.length
      ? { restaurant_id: restaurant.id, name: restaurant.name, is_open: restaurant.isOpen } : null,
    items: lines.map(({ dish, quantity, friend }) => ({
      dish_id: dish.id, name: dish.name, quantity, unit_price: dish.price, line_total: dish.price * quantity,
      ...dishFacts(dish), spice_level: dish.spiceLevel, ...(friend && { added_by: friend.name }),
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
    const own = before.lines.filter((l) => !l.friend);
    if (before.group && before.group.restaurantId !== restaurant.id) {
      throw new AppError("CART_RESTAURANT_CONFLICT", `Friends are adding dishes from ${before.restaurant!.name} to this cart, and one order is from one restaurant. ` +
        `Offer a dish from ${before.restaurant!.name}. To order elsewhere, the user has to end the group order in the app first.`, { cart_restaurant_id: before.group.restaurantId });
    }
    const keep = !input.replace_cart && own.length > 0;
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
      own.forEach((l) => assertSafe(l.dish, limits));
    } else {
      await tx.delete(cartItems).where(eq(cartItems.userId, user.id));
    }

    const quantity = input.quantity + (keep ? own.find((l) => l.dish.id === dish.id)?.quantity ?? 0 : 0);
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
    const after = await loadCart(tx, user.id);
    if (!changed.length) {
      const theirs = after.lines.find((l) => l.friend && l.dish.id === input.dish_id.trim().toUpperCase())?.friend;
      throw new AppError("NOT_FOUND", theirs ? `${theirs.name} added that dish for themselves. Only they can change it, or the user can remove it in the app.` : `${input.dish_id} is not in the cart.`);
    }
    if (!after.lines.some((l) => !l.friend)) await emptyCart(tx, user.id, false); // often the first half of a swap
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
  await (await getDb()).transaction(async (tx) => {
    await lockCart(tx, user.id);
    await emptyCart(tx, user.id);
    await tx.update(groups).set({ endedAt: new Date() }).where(and(eq(groups.hostId, user.id), isNull(groups.orderId), isNull(groups.endedAt)));
  });
  return viewCart(user);
}
