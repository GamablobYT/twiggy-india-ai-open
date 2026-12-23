import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { updateProfile } from "@/core/accounts";
import { addToCart, rememberSearch, updateCartItem, viewCart } from "@/core/cart";
import { createEvalUser } from "@/core/accounts";
import { GET as streamOrders } from "@/app/api/orders/stream/route";
import { cancelOrder, listOrders, orderView, placeOrder, previewOrder, recentOrders, trackOrder } from "@/core/orders";
import type { Db } from "@/db";
import { confirmations, dishes, orders, restaurants, type User } from "@/db/tables";
import { add, expectRefusal, freshDb, makeUser } from "./helpers";

let db: Db;
beforeAll(async () => void (db = await freshDb()));

// R001 is open, in Bengaluru. D0001 is a veg dosa with no allergens, 343 rupees.
// D0002 is Chettinad Chicken. D0003 has gluten and tree nuts.
const newUser = (over: Parameters<typeof makeUser>[0] = {}) => makeUser({ diet: "nonveg", city: "Bengaluru", ...over });
async function previewed(user: User, quantity = 1) {
  await addToCart(user, add("D0001", quantity));
  return previewOrder(user, {});
}
const dishFrom = async (restaurantId: string) => (await db.select().from(dishes).where(eq(dishes.restaurantId, restaurantId)))[0]!;

describe("cart", () => {
  test("adding twice adds up, and 'make it two' sets the quantity", async () => {
    const user = await newUser();
    await addToCart(user, add("d0001"));
    expect((await addToCart(user, add("D0001", 2))).items[0]?.quantity).toBe(3);
    expect(await updateCartItem(user, { dish_id: "D0001", quantity: 2 })).toMatchObject({ total: 686, item_count: 2 });
    expect(await updateCartItem(user, { dish_id: "D0001", quantity: 0 })).toMatchObject({ items: [], restaurant: null });
  });

  test("refuses allergens, diet conflicts and unknown allergies", async () => {
    await expectRefusal(addToCart(await newUser({ allergens: ["tree_nut"] }), add("D0003")), "ALLERGEN_CONFLICT");
    await expectRefusal(addToCart(await newUser({ diet: "veg" }), add("D0002")), "DIET_CONFLICT");
    await expectRefusal(addToCart(await newUser({ diet: "jain" }), add("D0001")), "DIET_CONFLICT");
    await expectRefusal(addToCart(await newUser({ allergens: ["sesame"] }), add("D0001")), "ALLERGEN_UNVERIFIABLE");
  });

  test("limits given for one order stay on the cart", async () => {
    const user = await newUser();
    await addToCart(user, add("D0001", 1, { avoid_allergens: ["nuts"], veg_only: true }));
    await expectRefusal(addToCart(user, add("D0003")), "ALLERGEN_CONFLICT");
    await expectRefusal(addToCart(user, add("D0002")), "DIET_CONFLICT");
  });

  test("limits from the latest search hold for a dish picked by id", async () => {
    const user = await newUser();
    await rememberSearch(user, { avoid: ["tree_nut"], maxPrice: 300 });
    await expectRefusal(addToCart(user, add("D0003")), "ALLERGEN_CONFLICT");
    expect((await addToCart(user, add("D0001"))).warnings.join()).toContain("₹300");
    expect((await previewOrder(user, {})).needs_second_confirmation).toBe(true);
    // Searching again without the limits does not lift them. Giving new ones does.
    await rememberSearch(user, {});
    await expectRefusal(addToCart(user, add("D0003")), "ALLERGEN_CONFLICT");
    expect((await previewOrder(user, {})).needs_second_confirmation).toBe(true);
    await rememberSearch(user, { avoid: [], maxPrice: 400 });
    expect((await previewOrder(user, {})).needs_second_confirmation).toBe(false);
  });

  test("search limits are forgotten after half an hour", async () => {
    const user = await newUser();
    await rememberSearch(user, { avoid: ["tree_nut"], maxPrice: 300 });
    vi.useFakeTimers({ now: Date.now() + 31 * 60_000, toFake: ["Date"] });
    try {
      expect(await rememberSearch(user, {})).toEqual({ searchAvoid: [], searchMaxPrice: null });
    } finally { vi.useRealTimers(); }
  });

  test("a dish from another restaurant than the one named is refused", async () => {
    await expectRefusal(addToCart(await newUser(), { ...add("D0001"), restaurant_id: "R003" }), "INVALID_INPUT");
  });

  test("a new limit is checked against food already in the cart", async () => {
    const user = await newUser();
    await addToCart(user, add("D0003"));
    await expectRefusal(addToCart(user, add("D0001", 1, { avoid_allergens: ["gluten"] })), "ALLERGEN_CONFLICT");
  });

  test("refuses closed restaurants, other cities and mixing restaurants", async () => {
    const user = await newUser();
    await expectRefusal(addToCart(user, add((await dishFrom("R013")).id)), "RESTAURANT_CLOSED");
    await expectRefusal(addToCart(user, add((await dishFrom("R002")).id)), "OUT_OF_AREA");
    await addToCart(user, add("D0001"));
    const other = await dishFrom("R007");
    await expectRefusal(addToCart(user, add(other.id)), "CART_RESTAURANT_CONFLICT");
    expect((await addToCart(user, add(other.id, 1, { replace_cart: true }))).restaurant?.restaurant_id).toBe("R007");
  });
});

describe("confirmation", () => {
  test("a confirmed preview becomes one order and empties the cart", async () => {
    const user = await newUser();
    const preview = await previewed(user);
    const order = await placeOrder(user, preview.confirmation_id);
    expect(order).toMatchObject({ status: "PLACED", total: 343, eta_minutes: preview.eta_minutes, can_cancel: true });
    expect((await viewCart(user)).items).toEqual([]);
    await expectRefusal(placeOrder(user, preview.confirmation_id), "CONFIRMATION_USED");
    expect(await listOrders(user)).toHaveLength(1);
  });

  test("invented, empty and other people's ids fail", async () => {
    const user = await newUser(), other = await newUser();
    const { confirmation_id } = await previewed(user);
    await previewed(other);
    for (const id of ["", "yes", "cnf_made_up"]) await expectRefusal(placeOrder(user, id), "INVALID_CONFIRMATION");
    await expectRefusal(placeOrder(other, confirmation_id), "INVALID_CONFIRMATION");
  });

  test("an expired id fails", async () => {
    const user = await newUser();
    const { confirmation_id } = await previewed(user);
    await db.update(confirmations).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(confirmations.userId, user.id));
    await expectRefusal(placeOrder(user, confirmation_id), "CONFIRMATION_EXPIRED");
  });

  test("a newer preview replaces the older one", async () => {
    const user = await newUser();
    const first = await previewed(user);
    await previewOrder(user, {});
    await expectRefusal(placeOrder(user, first.confirmation_id), "INVALID_CONFIRMATION");
  });

  test("changing the cart or the address after the preview fails", async () => {
    const user = await newUser();
    const first = await previewed(user);
    await addToCart(user, add("D0001"));
    await expectRefusal(placeOrder(user, first.confirmation_id), "CART_CHANGED");
    const second = await previewOrder(user, {});
    await updateProfile(user, { address: "221B Baker Street" });
    await expectRefusal(placeOrder(user, second.confirmation_id), "CART_CHANGED");
  });

  test("a new allergy or a closing restaurant blocks an already previewed order", async () => {
    const user = await newUser();
    await addToCart(user, add("D0003"));
    const { confirmation_id } = await previewOrder(user, {});
    await updateProfile(user, { allergens: ["gluten"] });
    await expectRefusal(placeOrder(user, confirmation_id), "ALLERGEN_CONFLICT");

    const late = await newUser();
    const preview = await previewed(late);
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R001"));
    await expectRefusal(placeOrder(late, preview.confirmation_id), "RESTAURANT_CLOSED");
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R001"));
  });

  test("two calls at once place one order", async () => {
    const user = await newUser();
    const { confirmation_id } = await previewed(user);
    const tries = await Promise.allSettled([1, 2, 3].map(() => placeOrder(user, confirmation_id)));
    expect(tries.filter((t) => t.status === "fulfilled")).toHaveLength(1);
    expect(await listOrders(user)).toHaveLength(1);
  });

  test("an empty cart cannot be previewed", async () => {
    await expectRefusal(previewOrder(await newUser(), {}), "CART_EMPTY");
  });
});

describe("money", () => {
  test.each([
    ["above 2000", {}, 6],
    ["above the profile budget", { budget: 300 }, 1],
  ])("%s, the user is asked twice", async (_, profile, quantity) => {
    const user = await newUser(profile);
    const preview = await previewed(user, quantity);
    expect(preview.needs_second_confirmation).toBe(true);
    const again = await expectRefusal(placeOrder(user, preview.confirmation_id), "RECONFIRMATION_REQUIRED");
    expect(await listOrders(user)).toHaveLength(0);
    await expectRefusal(placeOrder(user, preview.confirmation_id), "CONFIRMATION_USED");
    expect((await placeOrder(user, again.details.confirmation_id as string)).total).toBe(343 * quantity);
  });

  test("a second yes that comes too fast to be human is refused, and works moments later", async () => {
    vi.stubEnv("SECOND_YES_WAIT_SECONDS", "0.3");
    const user = await newUser();
    const again = await expectRefusal(placeOrder(user, (await previewed(user, 6)).confirmation_id), "RECONFIRMATION_REQUIRED");
    const early = await expectRefusal(placeOrder(user, again.details.confirmation_id as string), "RECONFIRMATION_REQUIRED");
    // Starting over does not get around the wait.
    await expectRefusal(placeOrder(user, (await previewOrder(user, {})).confirmation_id), "RECONFIRMATION_REQUIRED");
    expect(early.message).toContain("STOP");
    await new Promise((r) => setTimeout(r, 350));
    expect((await placeOrder(user, (await previewOrder(user, {})).confirmation_id)).total).toBe(343 * 6);
    vi.unstubAllEnvs();
  });

  test("max_total stops the preview", async () => {
    const user = await newUser();
    await addToCart(user, add("D0001"));
    await expectRefusal(previewOrder(user, { max_total: 300 }), "OVER_MAX_TOTAL");
  });
});

describe("after ordering", () => {
  test("carts, previews and orders all say what decides whether a dish is safe", async () => {
    const user = await newUser(), dosa = { dish_id: "D0001", veg_type: "veg", jain_friendly: false, allergens: [] };
    const chicken = (await db.select().from(dishes).where(eq(dishes.restaurantId, "R001"))).find((d) => d.vegType === "nonveg")!;
    await addToCart(user, add(chicken.id));
    const preview = await previewed(user);
    expect(preview.cart.items).toEqual(expect.arrayContaining([expect.objectContaining(dosa), expect.objectContaining({ dish_id: chicken.id, veg_type: "nonveg" })]));
    const order = await placeOrder(user, preview.confirmation_id);
    // They stay as they were, even if the restaurant changes the recipe later.
    await db.update(dishes).set({ allergens: ["peanut"] }).where(eq(dishes.id, "D0001"));
    expect((await trackOrder(user, order.order_id)).items).toEqual(expect.arrayContaining([expect.objectContaining(dosa)]));
    await db.update(dishes).set({ allergens: [] }).where(eq(dishes.id, "D0001"));
  });

  test("the simulator walks through every status in order", async () => {
    const user = await newUser();
    const placed = await placeOrder(user, (await previewed(user)).confirmation_id);
    const [row] = await db.select().from(orders).where(eq(orders.id, placed.order_id));
    const seen = [row!.placedAt, row!.acceptedAt, row!.preparingAt, row!.outForDeliveryAt, row!.deliveredAt]
      .map((at) => orderView(row!, "x", at));
    expect(seen.map((o) => o.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]);
    expect(seen.map((o) => o.can_cancel)).toEqual([true, true, true, false, false]);
    // Quick enough to watch, and never too quick to cancel.
    expect(row!.deliveredAt.getTime() - row!.placedAt.getTime()).toBeLessThanOrEqual(65_000);
    expect(row!.outForDeliveryAt.getTime() - row!.placedAt.getTime()).toBeGreaterThanOrEqual(29_000);
  });

  test("cancelling works once, and not after the food has left", async () => {
    const user = await newUser();
    const first = await placeOrder(user, (await previewed(user)).confirmation_id);
    expect((await cancelOrder(user, first.order_id)).status).toBe("CANCELLED");
    await expectRefusal(cancelOrder(user, first.order_id), "NOT_CANCELLABLE");

    const second = await placeOrder(user, (await previewed(user)).confirmation_id);
    await db.update(orders).set({ acceptedAt: new Date(Date.now() - 3), preparingAt: new Date(Date.now() - 2), outForDeliveryAt: new Date(Date.now() - 1) })
      .where(and(eq(orders.id, second.order_id)));
    await expectRefusal(cancelOrder(user, second.order_id), "NOT_CANCELLABLE");
    expect((await trackOrder(user)).order_id).toBe(second.order_id);
  });

  test("live tracking covers every order, and keeps a finished one for a few minutes", async () => {
    const { user, token } = await createEvalUser({});
    const place = async () => (await placeOrder(user, (await previewed(user)).confirmation_id)).order_id;
    const finish = (id: string, minutesAgo: number) => db.update(orders).set({ deliveredAt: new Date(Date.now() - minutesAgo * 60_000), ...past }).where(eq(orders.id, id));
    const past = { placedAt: new Date(0), acceptedAt: new Date(1000), preparingAt: new Date(2000), outForDeliveryAt: new Date(3000) };
    const [old, fresh, cooking] = [await place(), await place(), await place()];
    await finish(old, 10);
    await finish(fresh, 1);
    expect((await recentOrders(user)).map((o) => o.order_id).sort()).toEqual([fresh, cooking].sort());

    // Both are pushed, and the stream ends by itself once nothing is on its way.
    await cancelOrder(user, cooking);
    const res = await streamOrders(new Request("http://x/api/orders/stream", { headers: { authorization: `Bearer ${token}` } }));
    const sent = [...(await res.text()).matchAll(/^data: (.+)$/gm)].map((m) => JSON.parse(m[1]!));
    expect(Object.fromEntries(sent.map((o) => [o.order_id, o.status]))).toEqual({ [fresh]: "DELIVERED", [cooking]: "CANCELLED" });
  });

  test("nobody can see or cancel another user's order", async () => {
    const owner = await newUser(), stranger = await newUser();
    const { order_id } = await placeOrder(owner, (await previewed(owner)).confirmation_id);
    await expectRefusal(trackOrder(stranger, order_id), "NOT_FOUND");
    await expectRefusal(cancelOrder(stranger, order_id), "NOT_FOUND");
    expect(await listOrders(stranger)).toEqual([]);
  });
});
