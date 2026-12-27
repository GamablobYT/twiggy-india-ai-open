import { useEffect, useState } from "react";
import type { CartOutput, DishView } from "@/core/schemas";

/** What the user has tapped to that the server hasn't confirmed yet, by dish id. */
export type Want = { quantity: number; dish?: DishView; restaurant?: CartOutput["restaurant"] };
export type Wanted = ReadonlyMap<string, Want>;

type Uses = {
  /** How many the server last said there are. */
  saved: (dishId: string) => number;
  save: (dishId: string, quantity: number) => Promise<void>;
  /** Gets the real amounts again, then shows the problem. In that order, or taps meanwhile would clear it. */
  failed: (error: Error & { code?: string }, dishId: string, want: Want) => Promise<void>;
};

/** When a dish goes, its button does too, and quick taps would land on whatever takes its place. */
const GONE_MS = 400;

/**
 * People tap faster than a slow connection answers. Each tap counts from the last tap, not from the last
 * reply. Changes go out one at a time, and always with the newest amount, so many taps need few requests
 * and an old reply can't undo a newer tap.
 */
export function createAmounts(changed: (wanted: Wanted) => void) {
  let uses: Uses;
  let wanted: Wanted = new Map(), line: Promise<unknown> = Promise.resolve();
  let waiting = 0, version = 0, saving = false, problem = "", goneAt = -Infinity;
  const show = (edit: (w: Map<string, Want>) => void) => {
    const next = new Map(wanted);
    edit(next);
    changed(wanted = next);
  };

  /** Everything that changes the cart waits here for its turn, so replies arrive in the order of the changes. */
  function inTurn<T>(work: () => Promise<T>): Promise<T> {
    waiting++;
    version++;
    const mine = line.then(work).finally(() => { waiting--; version++; });
    line = mine.catch(() => {});
    return mine;
  }

  async function saveAll() {
    for (let next; (next = wanted.entries().next().value);) {
      const [id, want] = next;
      try {
        await uses.save(id, want.quantity);
        if (wanted.get(id) === want) show((w) => w.delete(id)); // else there were more taps, so it goes round again
      } catch (e) {
        problem = (e as Error).message;
        const last = wanted.get(id)!;
        await uses.failed(e as Error, id, last).catch(() => {});
        show((w) => w.delete(id));
      }
    }
    saving = false;
  }

  return {
    use(next: Uses) { uses = next; },
    inTurn,
    step(id: string, by: number, most: number, about: Omit<Want, "quantity"> = {}) {
      const before = wanted.get(id), now = before?.quantity ?? uses.saved(id), quantity = Math.max(0, Math.min(most, now + by));
      if (Date.now() - goneAt < GONE_MS) return void (goneAt = Date.now());
      if (quantity === now) return;
      if (quantity === 0) goneAt = Date.now();
      version++;
      show((w) => w.set(id, { ...before, ...about, quantity }));
      if (saving) return;
      saving = true;
      problem = "";
      void inTurn(saveAll);
    },
    /** Resolves once the server has everything, with what went wrong if some of it was refused. */
    async settled() {
      if (!waiting) return ""; // an older problem has been on screen already
      while (waiting) await line;
      return problem;
    },
    /** Tells a check for news whether its answer is already old: compare it from before and after. */
    get version() { return version; },
    get idle() { return waiting === 0; },
  };
}
export type Amounts = ReturnType<typeof createAmounts>;

export function useAmounts(uses: Uses): [Wanted, Amounts] {
  const [wanted, changed] = useState<Wanted>(new Map());
  const [amounts] = useState(() => createAmounts(changed));
  useEffect(() => amounts.use(uses));
  return [wanted, amounts];
}

type Line = { dish_id: string; name: string; quantity: number; line_total: number; added_by?: string };

/** The server's lines with the amounts the user has tapped to since. */
export function withWanted<L extends Line>(lines: L[], wanted: Wanted, add: (dish: DishView, quantity: number) => L): L[] {
  if (!wanted.size) return lines;
  const mine = lines.filter((l) => !l.added_by);
  const changed = mine.map((l) => {
    const quantity = wanted.get(l.dish_id)?.quantity ?? l.quantity;
    return { ...l, quantity, line_total: (l.line_total / l.quantity) * quantity };
  });
  const added = [...wanted].filter(([id, w]) => w.dish && !mine.some((l) => l.dish_id === id)).map(([, w]) => add(w.dish!, w.quantity));
  return [...[...changed, ...added].filter((l) => l.quantity > 0).sort((a, b) => a.dish_id.localeCompare(b.dish_id)), ...lines.filter((l) => l.added_by)];
}

/** The cart as it will be once the server has caught up. */
export function cartWithWanted(cart: CartOutput, wanted: Wanted): CartOutput {
  if (!wanted.size) return cart;
  const items = withWanted(cart.items, wanted, (d, quantity) => ({
    dish_id: d.dish_id, name: d.name, quantity, unit_price: d.price, line_total: d.price * quantity,
    veg_type: d.veg_type, jain_friendly: d.jain_friendly, allergens: d.allergens, spice_level: d.spice_level,
  }));
  const total = items.reduce((n, i) => n + i.line_total, 0), news = [...wanted.values()], budget = cart.user_limits.budget;
  const etas = [cart.eta_minutes ?? 0, ...news.map((w) => (w.quantity && w.dish?.eta_minutes) || 0)];
  return {
    ...cart, items, total,
    restaurant: items.length ? cart.restaurant ?? news.find((w) => w.restaurant)?.restaurant ?? null : null,
    item_count: items.reduce((n, i) => n + i.quantity, 0),
    eta_minutes: items.length ? Math.max(...etas) : null,
    over_budget: budget !== null && total > budget,
  };
}
