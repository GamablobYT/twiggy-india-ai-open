import { describe, expect, test } from "vitest";
import { distanceKm, parseCity } from "@/core/geo";
import { findViolation, limitsFor, normalizeAllergens, type Diet } from "@/core/safety";

const dish = (over: object = {}) => ({ name: "Test", allergens: [] as string[], vegType: "veg" as const, jainFriendly: false, ...over });

describe("allergen names", () => {
  test.each([
    [["Peanuts"], ["peanut"]],
    [["nuts"], ["peanut", "tree_nut"]],
    [["tree-nuts"], ["tree_nut"]],
    [["milk", "Lactose"], ["dairy"]],
    [["prawns"], ["shellfish"]],
    [["seafood"], ["fish", "shellfish"]],
    [["egg allergy"], ["egg"]],
    [["wheat, soya"], ["gluten", "soy"]],
    [["none", ""], []],
    [["Sesame"], ["sesame"]],
  ])("%j becomes %j", (input, expected) => expect(normalizeAllergens(input)).toEqual(expected));
});

describe("diet", () => {
  const veg = dish(), jain = dish({ jainFriendly: true }), egg = dish({ vegType: "egg" }), meat = dish({ vegType: "nonveg" });
  test.each<[Diet, boolean[]]>([
    ["veg", [true, true, false, false]],
    ["jain", [false, true, false, false]],
    ["eggetarian", [true, true, true, false]],
    ["nonveg", [true, true, true, true]],
  ])("%s", (diet, allowed) =>
    expect([veg, jain, egg, meat].map((d) => !findViolation(d, { diet, allergens: [] }))).toEqual(allowed));
});

test("an allergy with no data blocks every dish", () => {
  expect(findViolation(dish(), { diet: "nonveg", allergens: ["sesame"] })?.kind).toBe("unverifiable");
});

test("fish dishes are caught although the dataset does not tag them", () => {
  expect(findViolation(dish({ name: "Fish Fry (Large)", vegType: "nonveg" }), { diet: "nonveg", allergens: ["fish"] })?.kind).toBe("allergen");
});

test("a request can tighten the profile but never relax it", () => {
  const jain = { diet: "jain" as const, allergens: ["soy"] };
  expect(limitsFor(jain, { vegOnly: true, avoidAllergens: ["egg"] })).toEqual({ diet: "jain", allergens: ["egg", "soy"] });
  expect(limitsFor(jain, { vegOnly: false, avoidAllergens: [] })).toEqual({ diet: "jain", allergens: ["soy"] });
  expect(limitsFor({ diet: "eggetarian", allergens: [] }, { vegOnly: true }).diet).toBe("veg");
});

test("cities and distance", () => {
  expect(parseCity(" bangalore ")).toBe("Bengaluru");
  expect(parseCity("Kolkata")).toBeUndefined();
  expect(distanceKm({ lat: 12.97, lng: 77.59 }, { lat: 13.07, lng: 77.59 })).toBeCloseTo(11.1, 1);
});
