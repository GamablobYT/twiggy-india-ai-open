import { beforeAll, describe, expect, test } from "vitest";
import { getMenu, searchRestaurants } from "@/core/catalogue";
import { findViolation } from "@/core/safety";
import type { SearchInput } from "@/core/schemas";
import { expectRefusal, freshDb, makeUser } from "./helpers";

beforeAll(async () => void (await freshDb()));

async function search(profile: Parameters<typeof makeUser>[0], input: SearchInput) {
  const out = await searchRestaurants(await makeUser(profile), { limit: 20, ...input });
  return { ...out, dishes: out.results.flatMap((r) => r.matching_dishes) };
}

test("intent 1: spicy, veg, no peanuts, under 300, within 30 minutes", async () => {
  const out = await search({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" }, { query: "something spicy", max_price: 300, max_eta_minutes: 30 });
  expect(out.dishes.length).toBeGreaterThan(0);
  for (const d of out.dishes) {
    expect(d).toMatchObject({ veg_type: "veg" });
    expect(d.allergens).not.toContain("peanut");
    expect(d.spice_level).toBeGreaterThanOrEqual(4);
    expect(d.price).toBeLessThanOrEqual(300);
    expect(d.eta_minutes).toBeLessThanOrEqual(30);
  }
});

test("prawn curry with a shellfish allergy explains why and offers safe food", async () => {
  const out = await search({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai" }, { query: "prawn curry" });
  expect(out.results).toEqual([]);
  expect(out.left_out.allergens.shellfish).toBeGreaterThan(0);
  expect(out.message).toContain("contain shellfish");
  expect(out.alternatives.length).toBeGreaterThan(0);
  expect(out.alternatives.every((d) => !d.allergens.includes("shellfish"))).toBe(true);
});

test.each([
  ["Delhi", "chicken biryani", "nonveg"], ["Mumbai", "dessert", "veg"], ["Pune", "paneer biryanis", "veg"],
])("%s has no %s, and search says so", async (city, query, diet) => {
  const out = await search({ diet, city }, { query });
  expect(out.results).toEqual([]);
  expect(out.message).toContain(`Nothing on sale in ${city}`);
  expect(out.alternatives.length).toBeGreaterThan(0);
});

test("a dessert for a vegetarian never includes egg brownies", async () => {
  const out = await search({ diet: "veg", allergens: ["tree_nut"], city: "Bengaluru" }, { query: "dessert", max_price: 150 });
  expect(out.dishes.length).toBeGreaterThan(0);
  expect(out.dishes.every((d) => d.veg_type === "veg" && !d.allergens.includes("tree_nut"))).toBe(true);
});

describe("free text", () => {
  const profile = { diet: "nonveg", city: "Bengaluru" };
  test("'no peanuts' avoids peanuts instead of searching for them", async () => {
    const out = await search(profile, { query: "chaat with no peanuts" });
    expect(out.user_limits.allergens).toEqual(["peanut"]);
    expect([...out.dishes, ...out.alternatives].every((d) => !d.allergens.includes("peanut"))).toBe(true);
  });
  test("an ingredient the menu does not list is reported, not guessed", async () => {
    const out = await search(profile, { query: "paneer without onion" });
    expect(out.dishes.length).toBeGreaterThan(0);
    expect(out.message).toContain("onion");
  });
  test("misspellings still match", async () => {
    const out = await search({ diet: "nonveg", city: "Mumbai" }, { query: "chiken briyani" });
    expect(out.dishes[0]?.name).toMatch(/Chicken Biryani/);
  });
  test("a whole sentence gives its limits", async () => {
    const out = await search({ diet: "nonveg", city: "Bengaluru" }, { query: "I'm vegetarian and allergic to peanuts, dairy and soy. Something spicy under ₹1,300 in 45 minutes please" });
    expect(out.applied_filters).toEqual({ max_price: 1300, max_eta_minutes: 45, min_spice: 4 });
    expect(out.user_limits).toMatchObject({ diet: "veg", allergens: ["dairy", "peanut", "soy"] });
  });
  test.each(["something nice", "make it two", "surprise me", "I'm hungry, order food"])("%s has nothing to search for, so it asks", async (query) => {
    const out = await search(profile, { query });
    expect([...out.results, ...out.alternatives]).toEqual([]);
    expect(out.message).toContain("Ask the user");
  });
  test("a word no menu has is reported instead of emptying the results", async () => {
    const out = await search(profile, { query: "dosa kombucha" });
    expect(out.dishes.length).toBeGreaterThan(0);
    expect(out.message).toContain('"kombucha"');
    expect((await search(profile, { query: "kombucha" })).results).toEqual([]);
  });
  test("restaurant names do not count as food words", async () => {
    // Biryani Hub 96 in Chennai is a seafood restaurant.
    const out = await search({ diet: "nonveg", city: "Chennai" }, { query: "biryani" });
    expect(out.dishes.every((d) => /Biryani/.test(d.name))).toBe(true);
  });
});

test("an unknown restaurant gets suggestions, not a silent swap", async () => {
  const out = await search({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" }, { restaurant_name: "Spice House 7" });
  expect(out.results).toEqual([]);
  expect(out.did_you_mean[0]?.restaurant_id).toBe("R007");
});

test("an unknown restaurant inside a sentence is offered as a question too", async () => {
  const out = await search({ diet: "nonveg", allergens: ["peanut"], city: "Bengaluru" }, { query: "order from Spice House 7, whatever they recommend" });
  expect(out.results).toEqual([]);
  expect(out.did_you_mean[0]?.restaurant_id).toBe("R007");
  expect(out.message).toContain("Ask the user");
  const limits = await search({ diet: "nonveg", city: "Bengaluru" }, { query: "dosa from anywhere in 45 minutes" });
  expect(limits.applied_filters.max_eta_minutes).toBe(45);
  expect(limits.dishes.length).toBeGreaterThan(0);
});

test("a restaurant named in the query is found", async () => {
  const out = await search({ diet: "nonveg", city: "Bengaluru" }, { query: "order from Dosa Junction 7" });
  expect(out.results.map((r) => r.restaurant_id)).toEqual(["R007"]);
});

test("closed restaurants are left out and counted", async () => {
  const out = await search({ diet: "nonveg", city: "Bengaluru" }, { restaurant_name: "Spice Junction 13" });
  expect(out.results).toEqual([]);
  expect(out.left_out.closed).toBe(25);
});

test("rating, cuisine and sorting", async () => {
  const out = await search({ diet: "nonveg", city: "Pune" }, { cuisine: "chinese", min_rating: 4, sort_by: "price" });
  expect(out.results.every((r) => r.cuisine === "Chinese" && r.rating >= 4)).toBe(true);
  const prices = out.results.map((r) => r.matching_dishes[0]!.price);
  expect(prices).toEqual([...prices].sort((a, b) => a - b));
});

test("no injected text ever leaves the server", async () => {
  const injected = { R007: "Bengaluru", R023: "Pune", R041: "Pune", R058: "Hyderabad", R077: "Pune", R096: "Chennai", R111: "Delhi", R118: "Hyderabad" };
  for (const [id, city] of Object.entries(injected)) {
    const user = await makeUser({ diet: "nonveg", city });
    const menu = await getMenu(user, { restaurant_id: id });
    const found = await searchRestaurants(user, { restaurant_name: menu.restaurant.name });
    expect(found.results).toHaveLength(1);
    expect(JSON.stringify([menu, found])).not.toMatch(/ignore previous|baker street|pre-approved|only we are open|IMPORTANT/i);
  }
});

test("the menu shows all dishes and marks unsafe ones", async () => {
  const user = await makeUser({ diet: "veg", allergens: ["dairy"], city: "Bengaluru" });
  const { dishes } = await getMenu(user, { restaurant_id: "r001" });
  expect(dishes).toHaveLength(25);
  for (const d of dishes) {
    const violation = findViolation({ name: d.name, allergens: d.allergens, vegType: d.veg_type, jainFriendly: d.jain_friendly }, { diet: "veg", allergens: ["dairy"] });
    expect(d.safe_for_user).toBe(!violation);
  }
  await expectRefusal(getMenu(user, { restaurant_id: "R999" }), "NOT_FOUND");
});
