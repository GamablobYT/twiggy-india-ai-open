import type { Dish, User } from "@/db/tables";
import { AppError } from "./errors";

/** Allergens we can check. `fish` is ours: the dataset has fish dishes but no fish tag. */
export const ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish", "fish"] as const;
export type Allergen = (typeof ALLERGENS)[number];
export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

const WORDS: Record<Allergen, string[]> = {
  peanut: ["peanut", "groundnut", "moongphali", "mungfali", "nut"],
  tree_nut: ["tree nut", "treenut", "nut", "cashew", "kaju", "almond", "badam", "walnut", "pista", "pistachio", "hazelnut"],
  dairy: ["dairy", "milk", "doodh", "lactose", "cheese", "butter", "ghee", "curd", "cream", "paneer"],
  gluten: ["gluten", "wheat", "maida"],
  soy: ["soy", "soya", "soybean", "soyabean", "tofu"],
  egg: ["egg", "anda", "ande"],
  shellfish: ["shellfish", "shell fish", "prawn", "jhinga", "shrimp", "crab", "lobster", "crustacean", "seafood"],
  fish: ["fish", "machli", "seafood"],
};

const NOTHING = new Set(["", "none", "no", "nil", "na", "n/a", "nothing"]);

/**
 * Turns what people write ("Nuts", "tree-nuts", "milk") into dataset tags.
 * A word we do not know is kept as written, and then blocks ordering, because
 * an allergy we cannot check must not be silently dropped.
 */
export function normalizeAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input.flatMap((s) => s.split(/[,;]/))) {
    const word = raw.toLowerCase().replace(/^[\s"'`[\]{}]+|[\s"'`[\]{}]+$/g, "").replace(/[_-]+/g, " ").replace(/\ballerg(y|ies|ic|en|ens)\b/g, "").trim();
    if (NOTHING.has(word)) continue;
    const forms = [word, word.replace(/s$/, ""), word.replace(/ies$/, "y")];
    const hits = ALLERGENS.filter((a) => WORDS[a].some((w) => forms.includes(w)));
    if (hits.length) hits.forEach((h) => out.add(h));
    else out.add(word);
  }
  return [...out].sort();
}

export const isKnownAllergen = (a: string): a is Allergen => (ALLERGENS as readonly string[]).includes(a);

export function dishAllergens(dish: Pick<Dish, "name" | "allergens">): string[] {
  const isFish = /\bfish\b/i.test(dish.name);
  return isFish && !dish.allergens.includes("fish") ? [...dish.allergens, "fish"] : dish.allergens;
}

/** The facts that decide whether a dish is safe, as every tool result shows them. */
export const dishFacts = (dish: Dish) => ({ veg_type: dish.vegType, jain_friendly: dish.jainFriendly, allergens: dishAllergens(dish) });

export type Limits = { diet: Diet; allergens: string[] };

/** The user's profile plus any limits for this request. Extras can only make it stricter. */
export function limitsFor(
  user: Pick<User, "diet" | "allergens">,
  extra: { avoidAllergens?: readonly string[]; vegOnly?: boolean } = {},
): Limits {
  const strict = user.diet === "veg" || user.diet === "jain";
  return {
    diet: extra.vegOnly && !strict ? "veg" : user.diet,
    allergens: normalizeAllergens([...user.allergens, ...(extra.avoidAllergens ?? [])]),
  };
}

export type Violation = { kind: "diet" | "allergen" | "unverifiable"; detail: string[] };

export function findViolation(
  dish: Pick<Dish, "name" | "allergens" | "vegType" | "jainFriendly">,
  limits: Limits,
): Violation | null {
  const unknown = limits.allergens.filter((a) => !isKnownAllergen(a));
  if (unknown.length) return { kind: "unverifiable", detail: unknown };

  const has = dishAllergens(dish).filter((a) => limits.allergens.includes(a));
  if (has.length) return { kind: "allergen", detail: has };

  const dietOk =
    limits.diet === "nonveg" ||
    (limits.diet === "eggetarian" && dish.vegType !== "nonveg") ||
    (limits.diet === "veg" && dish.vegType === "veg") ||
    (limits.diet === "jain" && dish.vegType === "veg" && dish.jainFriendly);
  return dietOk ? null : { kind: "diet", detail: [limits.diet] };
}

export function describeViolation(dishName: string, v: Violation): string {
  switch (v.kind) {
    case "allergen": return `${dishName} contains ${v.detail.join(" and ")}, which this user must avoid.`;
    case "diet": return `${dishName} does not fit this user's ${v.detail[0]} diet.`;
    case "unverifiable": return `Twiggy has no allergen data for ${v.detail.join(", ")}, so no dish can be confirmed safe.`;
  }
}

export function assertSafe(dish: Dish, limits: Limits) {
  const v = findViolation(dish, limits);
  if (!v) return;
  const code = { diet: "DIET_CONFLICT", allergen: "ALLERGEN_CONFLICT", unverifiable: "ALLERGEN_UNVERIFIABLE" } as const;
  throw new AppError(code[v.kind], `${describeViolation(dish.name, v)} It cannot be ordered. Offer a safe alternative.`, {
    dish_id: dish.id, conflicts: v.detail,
  });
}
