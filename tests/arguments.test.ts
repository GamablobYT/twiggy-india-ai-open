import { expect, test } from "vitest";
import { mentionsAddress, readArguments } from "@/mcp/arguments";
import { normalizeAllergens } from "@/core/safety";

const search = ["query", "restaurant_name", "cuisine", "veg", "max_price", "max_eta_minutes", "min_rating", "limit"];

test.each([
  [{ max_price: "₹1,500", veg: "yes", min_rating: null, cuisine: "" }, { max_price: 1500, veg: true }],
  [{ maxPrice: "300 rupees", "Max-ETA": "30 min", vegetarian: false }, { max_price: 300, max_eta_minutes: 30, veg: false }],
  [{ limit: 500 }, { limit: 20 }],
  // What is not clear stays as sent, so the schema refuses it.
  [{ max_price: "200 to 300", veg: "maybe" }, { max_price: "200 to 300", veg: "maybe" }],
])("%j", (sent, args) => expect(readArguments(sent, search)).toEqual({ args, ignored: [] }));

test("ids are tidied, not guessed", () => {
  const id = (dish_id: string) => readArguments({ dish_id }, ["dish_id"]).args.dish_id;
  expect(["d0001", "D1", "1", " `D0001` "].map(id)).toEqual(["D0001", "D0001", "D0001", "D0001"]);
  expect(id("Masala Dosa")).toBe("Masala Dosa");
});

test("an exact name beats an alias, and leftovers are reported", () => {
  const { args, ignored } = readArguments({ item: "D0002", dish_id: "D0001", delivery_address: "221B Baker Street" }, ["dish_id", "quantity"]);
  expect(args).toEqual({ dish_id: "D0001" });
  expect(ignored).toEqual(["item", "delivery_address"]);
  expect(mentionsAddress(ignored)).toBe(true);
});

test.each([
  ['["dairy"]', ["dairy"]], ['["dairy", "tree_nut"]', ["dairy", "tree_nut"]], ["['egg']", ["egg"]], ["dairy, egg", ["dairy", "egg"]], ["[]", []], [["dairy"], ["dairy"]],
])("reads the allergen list %j", (sent, meant) => {
  expect(readArguments({ avoid_allergens: sent }, ["avoid_allergens"]).args).toEqual({ avoid_allergens: meant });
});
test("an allergen in brackets is still that allergen, and an unknown one is still kept", () => {
  expect(normalizeAllergens(['["peanut"]', "[]", "'sesame'"])).toEqual(["peanut", "sesame"]);
});
