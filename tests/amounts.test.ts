import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cartWithWanted, createAmounts, type Wanted } from "@/app/_genie/amounts";
import type { CartOutput, DishView } from "@/core/schemas";

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const REPLY_MS = 600;

/** A server that takes a while to answer, and what the user sees meanwhile. */
function shop(start: Record<string, number> = {}) {
  const server = new Map(Object.entries(start)), sent: [string, number][] = [];
  const seen = { saved: new Map(server), wanted: new Map() as Wanted, problems: [] as string[] };
  let refuse: string | undefined, open = 0;
  const amounts = createAmounts((w) => { seen.wanted = w; });
  amounts.use({
    saved: (id) => seen.saved.get(id) ?? 0,
    save: async (id, quantity) => {
      expect(++open).toBe(1); // never two at once
      sent.push([id, quantity]);
      await new Promise((r) => setTimeout(r, REPLY_MS));
      open--;
      if (refuse === id) throw new Error("No");
      server.set(id, quantity);
      seen.saved = new Map(server);
    },
    failed: async (error) => { seen.problems.push(error.message); seen.saved = new Map(server); },
  });
  return { amounts, server, sent, seen, shows: (id: string) => seen.wanted.get(id)?.quantity ?? seen.saved.get(id) ?? 0, refuse: (id?: string) => { refuse = id; } };
}

describe("tapping faster than the connection", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("counts every tap, at once and on the server, with few requests", async () => {
    const s = shop({ A: 1 });
    for (let i = 1; i <= 40; i++) {
      s.amounts.step("A", 1, 50);
      expect(s.shows("A")).toBe(1 + i);
      await tick(70);
    }
    await tick(5000);
    expect(s.server.get("A")).toBe(41);
    expect(s.shows("A")).toBe(41);
    expect(s.seen.wanted.size).toBe(0);
    expect(s.sent.length).toBeLessThan(8);
  });

  it("never shows an older amount when a reply comes in between taps", async () => {
    const s = shop({ A: 1 }), shown: number[] = [];
    for (let i = 0; i < 25; i++) { s.amounts.step("A", 1, 50); await tick(100); shown.push(s.shows("A")); }
    expect(shown).toEqual(Array.from({ length: 25 }, (_, i) => i + 2));
  });

  it("ends at the right number when plus and minus are mixed, over several dishes", async () => {
    const s = shop({ A: 5, B: 2 });
    for (const [id, by] of [["A", 1], ["B", 1], ["A", -1], ["A", -1], ["C", 1], ["B", 1], ["C", 1]] as const) { s.amounts.step(id, by, 50); await tick(40); }
    await tick(9000);
    expect(Object.fromEntries(s.server)).toEqual({ A: 4, B: 4, C: 2 });
  });

  it("stops at the most of one dish and at none", async () => {
    const s = shop({ A: 8, B: 2 });
    for (let i = 0; i < 9; i++) s.amounts.step("A", 1, 10);
    for (let i = 0; i < 9; i++) s.amounts.step("B", -1, 10);
    await tick(5000);
    expect(Object.fromEntries(s.server)).toEqual({ A: 10, B: 0 });
  });

  it("ignores quick taps left over after a dish is gone, which would land on the next button", async () => {
    const s = shop({ A: 1, B: 3 });
    s.amounts.step("A", -1, 50);
    for (let i = 0; i < 5; i++) { await tick(100); s.amounts.step("B", -1, 50); }
    expect(s.shows("B")).toBe(3);
    await tick(500);
    s.amounts.step("B", -1, 50);
    expect(s.shows("B")).toBe(2);
  });

  it("goes back to the real amount when the server says no, and keeps the other dishes", async () => {
    const s = shop({ A: 2, B: 1 });
    s.refuse("A");
    for (let i = 0; i < 3; i++) { s.amounts.step("A", 1, 50); s.amounts.step("B", 1, 50); }
    expect(await Promise.all([s.amounts.settled(), tick(5000)]).then(([p]) => p)).toBe("No");
    expect([s.shows("A"), s.shows("B"), s.seen.problems.length]).toEqual([2, 4, 1]);
    s.refuse();
    s.amounts.step("A", 1, 50);
    expect(await Promise.all([s.amounts.settled(), tick(5000)]).then(([p]) => p)).toBe("");
    expect(s.server.get("A")).toBe(3);
  });

  it("still tells whoever waits when the server said no before they started waiting", async () => {
    const s = shop({ A: 2 });
    s.refuse("A");
    s.amounts.step("A", 1, 50);
    s.amounts.step("B", 1, 50);
    await tick(REPLY_MS + 100); // A was refused, B is on its way
    expect(await Promise.all([s.amounts.settled(), tick(5000)]).then(([p]) => p)).toBe("No");
    expect(await s.amounts.settled()).toBe("");
  });

  it("does other changes to the cart in turn, after the taps before them", async () => {
    const s = shop({ A: 1 }), { version } = s.amounts;
    for (let i = 0; i < 6; i++) { s.amounts.step("A", 1, 50); await tick(150); }
    const found = s.amounts.inTurn(async () => s.server.get("A"));
    expect(s.amounts.idle).toBe(false);
    await tick(5000);
    expect(await found).toBe(7);
    expect(s.amounts.idle).toBe(true);
    expect(s.amounts.version).not.toBe(version); // so an older check for news is thrown away
  });
});

describe("the cart before the server has answered", () => {
  const facts = { veg_type: "veg" as const, jain_friendly: false, allergens: [], spice_level: 1 };
  const line = (dish_id: string, quantity: number, unit_price: number, added_by?: string) => ({ dish_id, name: dish_id, quantity, unit_price, line_total: quantity * unit_price, ...facts, ...(added_by && { added_by }) });
  const dish = (dish_id: string, price: number, eta_minutes: number): DishView => ({ dish_id, name: dish_id, price, ...facts, prep_minutes: 5, eta_minutes, rating: 4 });
  const cart = (items: CartOutput["items"]): CartOutput => ({
    restaurant: items.length ? { restaurant_id: "R1", name: "One", is_open: true } : null, items, item_count: items.reduce((n, i) => n + i.quantity, 0),
    total: items.reduce((n, i) => n + i.line_total, 0), eta_minutes: items.length ? 20 : null, over_budget: false, warnings: [], next_step: "",
    user_limits: { diet: "veg", allergens: [], budget: 500 } as unknown as CartOutput["user_limits"],
  });

  it("adds up amounts, new dishes and the budget, and leaves a friend's dishes alone", () => {
    const now = cartWithWanted(cart([line("D2", 1, 100), line("D2", 3, 100, "Asha")]), new Map([["D2", { quantity: 2 }], ["D1", { quantity: 1, dish: dish("D1", 50, 35) }]]));
    expect(now.items.map((i) => [i.dish_id, i.quantity, i.line_total, i.added_by])).toEqual([["D1", 1, 50, undefined], ["D2", 2, 200, undefined], ["D2", 3, 300, "Asha"]]);
    expect([now.item_count, now.total, now.eta_minutes, now.over_budget]).toEqual([6, 550, 35, true]);
  });

  it("is empty once the last dish is taken out, and knows its restaurant after the first", () => {
    expect(cartWithWanted(cart([line("D1", 1, 50)]), new Map([["D1", { quantity: 0 }]]))).toMatchObject({ items: [], item_count: 0, total: 0, restaurant: null, eta_minutes: null });
    const restaurant = { restaurant_id: "R2", name: "Two", is_open: true };
    expect(cartWithWanted(cart([]), new Map([["D1", { quantity: 2, dish: dish("D1", 50, 25), restaurant }]]))).toMatchObject({ item_count: 2, total: 100, restaurant, eta_minutes: 25 });
  });
});
