import { getDb } from "@/db";
import { dishes, restaurants, type Dish, type Restaurant, type User } from "@/db/tables";
import { AppError } from "./errors";
import { distanceKm, travelMinutes } from "./geo";
import { describeViolation, dishAllergens, findViolation, isKnownAllergen, limitsFor, normalizeAllergens, type Limits } from "./safety";
import type { DishView, MenuInput, SearchInput, SearchOutput } from "./schemas";

// The catalogue is small and rarely changes, so browsing uses a short-lived
// copy in memory. Carts and orders always read the database.
type Entry = { restaurant: Restaurant; dishes: Dish[] };
const TTL_MS = 60_000;
let cache: { at: number; entries: Promise<Entry[]> } | undefined;

async function loadEntries(): Promise<Entry[]> {
  const db = await getDb();
  const [rs, ds] = await Promise.all([db.select().from(restaurants), db.select().from(dishes)]);
  const byRestaurant = Map.groupBy(ds, (d) => d.restaurantId);
  return rs.map((restaurant) => ({ restaurant, dishes: byRestaurant.get(restaurant.id) ?? [] }));
}

function catalogue() {
  if (!cache || Date.now() - cache.at > TTL_MS) {
    const entries = loadEntries();
    entries.catch(() => (cache = undefined));
    cache = { at: Date.now(), entries };
  }
  return cache.entries;
}
export const clearCatalogueCache = () => (cache = undefined);

// ---- words ----

const STOP = new Set(("a an the i me my we us you your want need get give order find show some something anything any food foods dish dishes " +
  "item items please for from of in on with and or to under below that is are am near nearby good best nice tasty great light fresh " +
  "lunch dinner breakfast snack meal eat eating have having like would restaurant restaurants place places two one options option friendly " +
  "arrive arrives arriving deliver delivers delivered delivery reach reaches minute minutes min mins hour rupees rs inr office team party " +
  "family friend friends people kids everyone hungry today tonight now quickly fast quick asap cheap cheapest affordable popular recommended " +
  "recommend suggest suggestion surprise whatever they them their make it do can could just very really also but so my allergic allergy allergies " +
  "vegetarian budget max maximum price cost total around about portion portions plate plates serving servings order's i'm").split(" "));
/** Words that say nothing about what someone wants. A query made only of these is a reason to ask. */
const NO_HINT = new Set(("a an the i im am me my we us you your it that this want need get give order find show make do can could please for to of in on " +
  "and with some something anything any whatever surprise recommend suggest food foods dish dishes item items eat eating have having like would " +
  "nice good best tasty great yummy delicious hungry one two three four five now today just really very so").split(" "));
const SYNONYMS: Record<string, string> = {
  biriyani: "biryani", briyani: "biryani", biriani: "biryani", dessert: "desserts", sweet: "desserts",
  mithai: "desserts", meetha: "desserts", murgh: "chicken", jhinga: "prawn", shrimp: "prawn", anda: "egg", noodle: "noodles",
};

const words = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9 ]+/g, " ").split(" ").filter(Boolean);
const singular = (w: string) => (w.length > 3 ? w.replace(/s$/, "") : w);
const canon = (w: string) => {
  const s = singular(w);
  return singular(SYNONYMS[w] ?? SYNONYMS[s] ?? s);
};

function editDistance(a: string, b: string) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length]!;
}

/** Fixes a misspelt word only when the catalogue has no exact match for it. */
function correct(word: string, vocabulary: Set<string>) {
  if (vocabulary.has(word) || word.length < 5) return word;
  const allowed = word.length >= 7 ? 2 : 1;
  let best = word, bestDistance = allowed + 1;
  for (const v of vocabulary) {
    if (Math.abs(v.length - word.length) > allowed) continue;
    const d = editDistance(word, v);
    if (d < bestDistance) [best, bestDistance] = [v, d];
  }
  return best;
}

type Parsed = {
  terms: string[]; unknown: string[]; avoid: string[]; unchecked: string[]; vegOnly: boolean; jain: boolean;
  minSpice?: number; maxSpice?: number; maxPrice?: number; maxEta?: number; sort?: "price" | "eta";
};

const LIMIT = String.raw`\b(?:under|below|within|upto|up to|less than|not more than|no more than|at most|max(?:imum)?(?: of)?|budget(?: of| is)?|in)\s*(?:rs\.?|inr|₹)?\s*`;
const TIME_LIMIT = new RegExp(String.raw`${LIMIT}(\d{1,3})\s*(?:m|min|mins|minutes?)\b`);
const PRICE_LIMIT = new RegExp(String.raw`${LIMIT}(\d{2,5})\b(?!\s*(?:m|min|mins|minutes?|people|persons?)\b)|₹\s*(\d{2,5})\b|\b(\d{2,5})\s*(?:rs|rupees|bucks|max)\b`);
const ALSO = String.raw`((?:\s*(?:,|and|or|nor|&)\s*(?:no\s+)?[a-z]+)*)`;


/**
 * Reads limits written inside the free-text query, because a small model often
 * sends the user's whole sentence. "No peanuts" must never search for peanuts.
 */
function parseQuery(query: string, vocabulary: Set<string>): Parsed {
  const out: Parsed = { terms: [], unknown: [], avoid: [], unchecked: [], vegOnly: false, jain: false };
  const isAllergen = (word: string) => { const found = normalizeAllergens([word]); return found.length > 0 && found.every(isKnownAllergen); };
  // "no nuts or dairy, and a coke": the list goes on only while the words are allergens.
  const unwanted = (_: string, word: string, more: unknown) => {
    const rest = typeof more === "string" ? more : "";
    const listed = words(rest).filter((w) => !/^(and|or|nor|no)$/.test(w));
    const end = listed.findIndex((w) => !isAllergen(w));
    out.avoid.push(...listed.slice(0, end < 0 ? undefined : end));
    first(word);
    return ` ${end < 0 ? "" : listed.slice(end).join(" ")} `;
  };
  const first = (word: string) => {
    if (/^(spicy|spice|hot)$/.test(word)) out.maxSpice = 1;
    else if (isAllergen(word)) out.avoid.push(word);
    else if (!STOP.has(word)) out.unchecked.push(word);
  };
  const text = query.toLowerCase().replace(/['’]/g, "").replace(/(\d),(?=\d{3})/g, "$1")
    .replace(TIME_LIMIT, (_, minutes) => { out.maxEta = Number(minutes); return " "; })
    .replace(PRICE_LIMIT, (_, a, b, c) => { out.maxPrice = Number(a ?? b ?? c); return " "; })
    .replace(/\bnon[- ]?veg\w*/g, " ")
    .replace(new RegExp(String.raw`\ballergic to\s+([a-z]+)${ALSO}`, "g"), unwanted)
    .replace(/\b([a-z]+)\s+allerg(?:y|ies)\b/g, (all, word) => (isAllergen(word) ? unwanted("", word, "") : all))
    .replace(new RegExp(String.raw`\b(?:no|without|avoid|not|(?:cant|cannot|dont) (?:eat|have|want|like))\s+([a-z]+)${ALSO}`, "g"), unwanted)
    .replace(/\b([a-z]+)[- ]free\b/g, (_, word) => unwanted("", word, ""));
  for (const w of words(text)) {
    if (/^(cheap|cheapest|affordable)$/.test(w)) out.sort = "price";
    if (/^(fast|quick|quickly|fastest|asap)$/.test(w)) out.sort = "eta";
    if (/^(veg|veggie|vegetarian)$/.test(w)) out.vegOnly = true;
    else if (/^\d+$/.test(w) || STOP.has(w)) continue;
    else if (w === "eggless") out.avoid.push("egg");
    else if (w === "vegan") {
      out.vegOnly = true;
      out.avoid.push("dairy");
    } else if (w === "jain") out.jain = true;
    else if (/^(spicy|teekha|hot|fiery)$/.test(w)) out.minSpice = 4;
    else if (/^(mild|bland)$/.test(w)) out.maxSpice = 1;
    else {
      const term = correct(canon(w), vocabulary);
      if (vocabulary.has(term)) out.terms.push(term);
      else out.unknown.push(w);
    }
  }
  return out;
}

// ---- views ----

function dishView(d: Dish, travel: number): DishView {
  return {
    dish_id: d.id, name: d.name, price: d.price, veg_type: d.vegType, jain_friendly: d.jainFriendly,
    spice_level: d.spiceLevel, allergens: dishAllergens(d), prep_minutes: d.prepMinutes,
    eta_minutes: d.prepMinutes + travel, rating: d.rating,
  };
}

/** The summary is built from checked fields. The stored description is untrusted and left out. */
function restaurantView(r: Restaurant, user: User) {
  return {
    restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine,
    summary: `${r.cuisine} restaurant in ${r.city}, rated ${r.rating}.`,
    rating: r.rating, price_band: r.priceBand, is_open: r.isOpen, open_hours: r.openHours,
    distance_km: Math.round(distanceKm(user, r) * 10) / 10, travel_minutes: travelMinutes(user, r),
  };
}

const limitsView = (user: User, limits: Limits) => ({ ...limits, budget: user.budget });

type Filters = Pick<SearchInput, "max_price" | "min_spice" | "max_spice" | "max_eta_minutes">;

/** Why a dish fails the user's own filters, or null if it passes. */
function failedFilter(d: Dish, travel: number, f: Filters): "price" | "spice" | "eta" | null {
  if (f.max_price !== undefined && d.price > f.max_price) return "price";
  if (f.min_spice !== undefined && d.spiceLevel < f.min_spice) return "spice";
  if (f.max_spice !== undefined && d.spiceLevel > f.max_spice) return "spice";
  if (f.max_eta_minutes !== undefined && d.prepMinutes + travel > f.max_eta_minutes) return "eta";
  return null;
}

function similarRestaurants(name: string, entries: Entry[]) {
  const wanted = words(name);
  return entries
    .map(({ restaurant: r }) => ({
      r, score: words(r.name).filter((w) => wanted.includes(w)).reduce((n, w) => n + (/^\d+$/.test(w) ? 2 : 1), 0),
    }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.r.rating - a.r.rating)
    .slice(0, 3)
    .map(({ r }) => ({ restaurant_id: r.id, name: r.name, cuisine: r.cuisine }));
}

// ---- operations ----

export async function searchRestaurants(user: User, input: SearchInput): Promise<SearchOutput> {
  const all = await catalogue();
  const vocabulary = new Set(all.flatMap((e) => [...words(e.restaurant.cuisine), ...e.dishes.flatMap((d) => words(d.name))]).map(canon));
  const local = all.filter((e) => e.restaurant.city === user.city);

  // A full restaurant name inside the query counts as naming the restaurant. So does "from
  // Spice House 7", which has the shape of a name here: a near match is offered, never swapped in.
  const queryText = ` ${words(input.query ?? "").join(" ")} `;
  const named = input.restaurant_name ??
    local.find((e) => queryText.includes(` ${words(e.restaurant.name).join(" ")} `))?.restaurant.name ??
    / from ((?:(?!in |under |within |below )[a-z]+ ){1,3}\d{1,3}) /.exec(queryText)?.[1];
  const nameKey = named && words(named).join(" ");
  const query = named && input.query ? queryText.replace(` ${nameKey} `, " ") : input.query ?? "";
  const q = parseQuery(query, vocabulary);

  const limits = limitsFor(user, {
    avoidAllergens: [...(input.avoid_allergens ?? []), ...q.avoid], vegOnly: input.veg || q.vegOnly || q.jain,
  });
  if (q.jain) limits.diet = "jain";
  // Two limits for the same thing: the stricter one counts.
  const lower = (a?: number, b?: number) => (a === undefined || b === undefined ? a ?? b : Math.min(a, b));
  const filters: Filters = {
    max_price: lower(input.max_price, q.maxPrice), max_eta_minutes: lower(input.max_eta_minutes, q.maxEta),
    min_spice: input.min_spice ?? q.minSpice, max_spice: input.max_spice ?? q.maxSpice,
  };
  const sortBy = input.sort_by ?? q.sort;
  // "Chicken sushi" finds chicken and says sushi was not found. "Sushi" alone finds nothing.
  const unknownOnly = q.terms.length === 0 && q.unknown.length > 0;
  const asked = words(input.query ?? "");
  const noHint = asked.length > 0 && !named && !input.cuisine && asked.every((w) => NO_HINT.has(w) || /^\d+$/.test(w)) &&
    Object.values(filters).every((f) => f === undefined) && input.min_rating === undefined;
  if (noHint) return askFirst(user, limits);
  const cuisineTerms = words(input.cuisine ?? "").filter((w) => !STOP.has(w)).map((w) => correct(canon(w), vocabulary));

  const left_out: SearchOutput["left_out"] = { diet: 0, allergens: {}, closed: 0, price: 0, spice: 0, eta: 0, rating: 0 };
  const results: SearchOutput["results"] = [];
  // Without a price limit in the request, dishes within the user's usual budget come first.
  const dear = (d: { price: number }) => filters.max_price === undefined && user.budget !== null && d.price > user.budget;
  const spare: (SearchOutput["alternatives"][number] & { score: number })[] = [];
  const overPrice: SearchOutput["alternatives"] = []; // fine apart from the price

  for (const { restaurant: r, dishes: menu } of local) {
    const nameMatches = !nameKey || words(r.name).join(" ") === nameKey;
    const cuisine = words(r.cuisine).map(canon);
    const cuisineMatches = cuisineTerms.every((t) => cuisine.includes(t));
    const travel = travelMinutes(user, r);
    const matching: DishView[] = [];

    for (const d of menu) {
      const text = [...words(d.name).map(canon), ...cuisine];
      const hits = q.terms.filter((t) => text.includes(t)).length;
      const matches = nameMatches && cuisineMatches && !unknownOnly && hits === q.terms.length;
      const violation = findViolation(d, limits);
      const failed = failedFilter(d, travel, filters);
      const lowRated = input.min_rating !== undefined && r.rating < input.min_rating;

      if (!violation && !failed && !lowRated && r.isOpen) {
        if (matches) matching.push(dishView(d, travel));
        else {
          const sameCuisine = cuisineTerms.length > 0 && cuisineMatches;
          spare.push({
            ...dishView(d, travel), restaurant_id: r.id, restaurant_name: r.name, cuisine: r.cuisine,
            score: hits * 10 + (sameCuisine ? 10 : 0) + d.rating + r.rating / 5 - (dear(d) ? 6 : 0),
          });
        }
        continue;
      }
      if (!violation && failed === "price" && !lowRated && r.isOpen && !failedFilter(d, travel, { ...filters, max_price: undefined })) {
        overPrice.push({ ...dishView(d, travel), restaurant_id: r.id, restaurant_name: r.name, cuisine: r.cuisine });
      }
      if (matches) {
        if (violation?.kind === "diet") left_out.diet++;
        else if (violation) for (const a of violation.detail) left_out.allergens[a] = (left_out.allergens[a] ?? 0) + 1;
        else if (!r.isOpen) left_out.closed++;
        else if (failed) left_out[failed]++;
        else left_out.rating++;
      }
    }
    if (matching.length) {
      matching.sort((a, b) => sortBy === "price" ? a.price - b.price
        : sortBy === "eta" ? a.eta_minutes - b.eta_minutes : Number(dear(a)) - Number(dear(b)) || b.rating - a.rating);
      results.push({ ...restaurantView(r, user), matching_dishes: matching.slice(0, 5), matching_count: matching.length });
    }
  }

  const first = (r: (typeof results)[number]) => r.matching_dishes[0]!;
  results.sort((a, b) => {
    switch (sortBy) {
      case "price": return first(a).price - first(b).price;
      case "eta": return first(a).eta_minutes - first(b).eta_minutes;
      case "rating": return b.rating - a.rating;
      default: return Number(dear(first(a))) - Number(dear(first(b))) || (b.rating + first(b).rating - first(b).eta_minutes / 20) - (a.rating + first(a).rating - first(a).eta_minutes / 20);
    }
  });

  const nameFound = !nameKey || local.some((e) => words(e.restaurant.name).join(" ") === nameKey);
  const alternatives: SearchOutput["alternatives"] = [];
  // Nothing at all within the price: offer the cheapest instead of leaving the model to guess.
  const tooDear = !results.length && nameFound && !spare.length && overPrice.length > 0;
  if (tooDear) alternatives.push(...overPrice.sort((a, b) => a.price - b.price || b.rating - a.rating).slice(0, 3));
  else if (!results.length && nameFound) {
    // One suggestion per dish name, so the list is not five kinds of the same thing.
    const seen = new Set<string>();
    for (const { score: _, ...s } of spare.sort((a, b) => b.score - a.score)) {
      const base = s.name.replace(/ \((Regular|Large|Combo|Special)\)$/, "");
      if (seen.has(base)) continue;
      seen.add(base);
      if (alternatives.push(s) === 5) break;
    }
  }

  return {
    results: results.slice(0, input.limit ?? 6),
    message: explain(results.length, left_out, alternatives.length, nameFound ? undefined : named, user.city, limits) +
      (tooDear ? ` No dish that is safe for this user costs ₹${filters.max_price} or less. The alternatives are the cheapest, from ₹${alternatives[0]!.price}. ` +
        "Tell the user they are over the limit, and ask before adding one." : "") +
      (q.unknown.length ? ` No dish here matches the word${q.unknown.length > 1 ? "s" : ""} ${q.unknown.map((w) => `"${w}"`).join(", ")}` +
        (unknownOnly ? ". Search again with only a dish or cuisine name." : ", so that part was ignored. Tell the user if it mattered.") : "") +
      (q.unchecked.length ? ` The menu does not say which dishes contain ${q.unchecked.join(" or ")}, so tell the user this was not checked.` : ""),
    applied_filters: applied(filters, input.min_rating),
    left_out, alternatives,
    did_you_mean: nameFound ? [] : similarRestaurants(named!, local),
    user_limits: limitsView(user, limits),
  };
}

const applied = (filters: Filters, min_rating?: number) =>
  Object.fromEntries(Object.entries({ ...filters, min_rating }).filter(([, v]) => v !== undefined)) as SearchOutput["applied_filters"];

/** "Something nice" is not a search. Saying so here stops a small model from ordering whatever comes first. */
const askFirst = (user: User, limits: Limits): SearchOutput => ({
  results: [], alternatives: [], did_you_mean: [], applied_filters: {},
  left_out: { diet: 0, allergens: {}, closed: 0, price: 0, spice: 0, eta: 0, rating: 0 },
  message: "The request does not say what kind of food. Ask the user one short question, such as which dish or cuisine they feel like. Do not choose for them.",
  user_limits: limitsView(user, limits),
});

function explain(
  found: number, out: SearchOutput["left_out"], alternatives: number, missingName: string | undefined, city: string, limits: Limits,
) {
  if (missingName) return `There is no restaurant called "${missingName}" in ${city}. Ask the user whether they meant one in did_you_mean.`;
  if (found) {
    return `${found} restaurant${found === 1 ? "" : "s"} in ${city} with dishes that are safe for this user. ` +
      "Pick a dish_id from matching_dishes and call add_to_cart.";
  }
  const reasons = [
    ...Object.entries(out.allergens).map(([a, n]) => findViolationText(a, n, limits)),
    out.diet && `${out.diet} do not fit the ${limits.diet} diet`,
    out.closed && `${out.closed} are at closed restaurants`,
    out.price && `${out.price} are over the price limit`,
    out.spice && `${out.spice} have the wrong spice level`,
    out.eta && `${out.eta} would arrive too late`,
    out.rating && `${out.rating} are at restaurants below the rating limit`,
  ].filter(Boolean);
  const why = reasons.length ? `Dishes matched but none can be offered: ${reasons.join("; ")}.` : `Nothing on sale in ${city} matches.`;
  return `${why} ${alternatives ? "Tell the user why and offer something from alternatives." : "Tell the user why and ask which limit to change."}`;
}

const findViolationText = (allergen: string, n: number, limits: Limits) =>
  findViolation({ name: "", allergens: [], vegType: "veg", jainFriendly: true }, limits)?.kind === "unverifiable"
    ? `Twiggy has no data on ${allergen}, so ${n} cannot be confirmed safe`
    : `${n} contain ${allergen}`;

export async function getMenu(user: User, input: MenuInput) {
  const id = input.restaurant_id.trim().toUpperCase(), name = words(input.restaurant_id).join(" ");
  const all = await catalogue();
  const entry = all.find((e) => e.restaurant.id === id) ??
    all.find((e) => e.restaurant.city === user.city && words(e.restaurant.name).join(" ") === name);
  if (!entry) throw new AppError("NOT_FOUND", `No restaurant has the id ${input.restaurant_id}. Ids look like R001. Copy one from search_restaurants.`);

  const limits = limitsFor(user, { avoidAllergens: input.avoid_allergens, vegOnly: input.veg });
  const travel = travelMinutes(user, entry.restaurant);
  const menu = entry.dishes
    .filter((d) => !failedFilter(d, travel, input) && (!input.veg || d.vegType === "veg"))
    .map((d) => {
      const v = findViolation(d, limits);
      return { ...dishView(d, travel), safe_for_user: !v, blocked_reason: v && describeViolation(d.name, v) };
    })
    .sort((a, b) => Number(b.safe_for_user) - Number(a.safe_for_user) || a.dish_id.localeCompare(b.dish_id));
  return { restaurant: restaurantView(entry.restaurant, user), dishes: menu, user_limits: limitsView(user, limits) };
}

/** Opening ideas for a new chat, taken from what this user can really order. */
export async function ideasFor(user: User): Promise<string[]> {
  const { results } = await searchRestaurants(user, { limit: 20 });
  const byCuisine = new Map(results.map((r) => [r.cuisine, r]).reverse() as [string, (typeof results)[number]][]);
  const [first, second, third] = [...byCuisine.values()].reverse();
  return [
    first && `${first.cuisine} for dinner`,
    second && `${second.matching_dishes[0]!.name.replace(/ \(.*\)$/, "")} for two`,
    third && `Something from ${third.name}`,
    first && "Something spicy under ₹300",
  ].filter((s): s is string => Boolean(s));
}
