import type { User } from "@/db/tables";
import { listOrders } from "./orders";

export type PastDish = { dish_id: string; name: string; restaurant_id: string; restaurant: string; times: number; quantity: number };

/** Dishes this user has ordered, most often first, then latest first. Cancelled orders don't count. */
export async function pastDishes(user: User, onlyLastOrder = false): Promise<PastDish[]> {
  const orders = (await listOrders(user)).filter((o) => o.status !== "CANCELLED"); // newest first
  const byId = new Map<string, PastDish>();
  for (const o of onlyLastOrder ? orders.slice(0, 1) : orders) {
    for (const i of o.items) {
      if (i.added_by) continue; // a friend's taste, not theirs
      const seen = byId.get(i.dish_id);
      if (seen) seen.times++;
      else byId.set(i.dish_id, { dish_id: i.dish_id, name: i.name, restaurant_id: o.restaurant.restaurant_id, restaurant: o.restaurant.name, times: 1, quantity: i.quantity });
    }
  }
  return [...byId.values()].sort((a, b) => b.times - a.times);
}

/** Ordering something once does not make it a habit. */
export const isUsual = (d: PastDish) => d.times >= 2;
