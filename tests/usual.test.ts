import { beforeAll, describe, expect, test } from "vitest";
import { addToCart } from "@/core/cart";
import { ideasFor, searchRestaurants } from "@/core/catalogue";
import { updateProfile } from "@/core/accounts";
import { cravingsFor, describeMoment } from "@/core/moment";
import { cancelOrder, placeOrder, previewOrder } from "@/core/orders";
import type { User } from "@/db/tables";
import { add, freshDb, makeUser } from "./helpers";

beforeAll(async () => void (await freshDb()));

async function order(user: User, dishId: string, quantity = 1) {
  await addToCart(user, add(dishId, quantity));
  return placeOrder(user, (await previewOrder(user, {})).confirmation_id);
}
const find = async (user: User, query: string) => {
  const out = await searchRestaurants(user, { query });
  return { ...out, ids: out.results.flatMap((r) => r.matching_dishes.map((d) => d.dish_id)) };
};
const at = (hour: number) => new Date(Date.UTC(2026, 11, 23, hour, 0) - 5.5 * 3_600_000); // an hour in India

describe("the usual", () => {
  test("is what they order most, and 'last order' is the latest", async () => {
    const user = await makeUser({ diet: "nonveg", city: "Bengaluru" });
    await order(user, "D0001", 2);
    await order(user, "D0001", 2);
    await order(user, "D0002");
    const usual = await find(user, "my usual please");
    expect(usual.ids).toEqual(["D0001", "D0002"]);
    expect(usual.message).toMatch(/ordered 2 times, 2 last time/);
    for (const q of ["same as last time", "mera pichla order phir se"]) expect((await find(user, q)).ids).toEqual(["D0002"]);
    expect((await find(user, "something nice")).message).toContain("their usual: Mysore Masala Dosa from Chaat Hub 1");
    expect((await ideasFor(user, describeMoment(at(13), null, "Bengaluru")))[0]).toEqual({ label: "Your usual from Chaat Hub 1?", say: "My usual from Chaat Hub 1" });
  });

  test("nobody else's orders count, nor cancelled ones", async () => {
    const user = await makeUser({ diet: "nonveg", city: "Bengaluru" });
    await cancelOrder(user, (await order(user, "D0001")).order_id);
    const none = await find(user, "the usual");
    expect(none.ids).toEqual([]);
    expect(none.message).toMatch(/not ordered anything yet.*ask/);
  });

  test("a new allergy comes before an old habit", async () => {
    const user = await makeUser({ diet: "nonveg", city: "Bengaluru" });
    await order(user, "D0003");
    await order(user, "D0003");
    const careful = await updateProfile(user, { allergens: ["tree_nut"] });
    const out = await find(careful, "my usual");
    expect(out.ids).toEqual([]);
    expect(out.left_out.allergens).toEqual({ tree_nut: 1 });
    expect((await ideasFor(careful, describeMoment(at(13), null, "Bengaluru"))).some((i) => i.label.includes("usual"))).toBe(false);
  });
});

describe("ideas", () => {
  test.each([[8, "morning", "breakfast"], [13, "afternoon", "lunch"], [17, "evening", "evening"], [21, "night", "dinner"], [2, "Late night", "late"]] as const)(
    "%i:00 in India", (hour, words, part) => {
      const m = describeMoment(at(hour), null, "Pune");
      expect(m.part).toBe(part);
      expect(m.line.toLowerCase()).toBe(`${words.toLowerCase()} in pune`);
    });

  test("suit the weather and the hour, and can always be ordered", async () => {
    const rain = describeMoment(at(8), { celsius: 24, kind: "rain" }, "Pune");
    expect(rain.line).toBe("Rainy morning in Pune, 24°C");
    expect(cravingsFor(rain).weather[0]).toEqual({ dish: "Pav Bhaji", why: "for this rain" });
    const user = await makeUser({ diet: "veg", allergens: ["dairy", "gluten"], city: "Pune" });
    const ideas = await ideasFor(user, rain);
    expect(ideas.map((i) => i.label)).toEqual(expect.arrayContaining(["Medu Vada for this rain", "Idli Sambar for breakfast"]));
    for (const { say } of ideas) expect((await find(user, say)).ids.length, say).toBeGreaterThan(0);
  });

  test("every city, diet and hour gives someone something to tap", async () => {
    for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
      const user = await makeUser({ diet: "jain", city });
      for (const hour of [8, 13, 17, 21, 2]) expect((await ideasFor(user, describeMoment(at(hour), { celsius: 35, kind: "hot" }, city))).length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("Hinglish", () => {
  const user = () => makeUser({ diet: "nonveg", city: "Bengaluru" });
  test("limits after the number", async () => {
    const out = await find(await user(), "bhai 250 ke andar kuch teekha mangwa do, jaldi");
    expect(out.applied_filters).toEqual({ max_price: 250, min_spice: 4 });
    expect(out.ids.length).toBeGreaterThan(0);
    expect((await find(await user(), "30 minute mein dosa bhej do")).applied_filters).toEqual({ max_eta_minutes: 30 });
  });
  test.each(["kuch meetha chahiye, dairy nahi", "bina doodh ke kuch meetha", "meetha bhej do doodh ke bina"])("%s", async (query) => {
    const out = await find(await user(), query);
    expect(out.user_limits.allergens).toEqual(["dairy"]);
    expect(out.results.every((r) => r.cuisine === "Desserts")).toBe(true);
    expect(out.message).not.toContain("No dish here matches");
  });
  test("no hint in Hinglish is a question too", async () => {
    expect((await find(await user(), "bhai kuch accha sa khila do")).message).toContain("Ask the user");
  });
});
