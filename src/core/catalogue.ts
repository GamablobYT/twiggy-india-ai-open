import { getDb } from "@/db";
import { dishes, restaurants, type Dish, type Restaurant, type User } from "@/db/tables";
import { AppError } from "./errors";
import { distanceKm, travelMinutes } from "./geo";
import { describeViolation, dishFacts, findViolation, isKnownAllergen, limitsFor, normalizeAllergens, type Limits } from "./safety";
import { cravingsFor, momentFor, type Moment } from "./moment";
import type { DishView, MenuInput, SearchInput, SearchOutput } from "./schemas";
import { isUsual, pastDishes, type PastDish } from "./usual";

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
  "vegetarian budget max maximum price cost total around about portion portions plate plates serving servings order's i'm " +
  // Hinglish. "do" is two, or part of "give me".
  "kuch mujhe mujhko hume mere mera meri liye chahiye chaiye mangwa mangwao mangwado manga mangao mangado bhej bhejo bhejdo de dedo dena dijiye lao kar karo kardo " +
  "ek teen bhai yaar hai hain hu hoon ka ki ke ko se mein aaj abhi khana khane khila khilao accha acha achha acchi sa si wala wali wale aur koi lagi bhook dost doston ghar").split(" "));
/** Words that say nothing about what someone wants. A query made only of these is a reason to ask. */
const NO_HINT = new Set(("a an the i im am me my we us you your it that this want need get give order find show make do can could please for to of in on " +
  "and with some something anything any whatever surprise recommend suggest food foods dish dishes item items eat eating have having like would " +
  "nice good best tasty great yummy delicious hungry one two three four five now today just really very so " +
  "kuch mujhe mere mera liye chahiye chaiye mangwa mangwao mangwado manga mangao bhej bhejo bhejdo de dedo khila khilao khana khane kar karo kardo bhai yaar hai sa accha acha achha badhiya koi bhook lagi").split(" "));
const SYNONYMS: Record<string, string> = {
  biriyani: "biryani", briyani: "biryani", biriani: "biryani", dessert: "desserts", sweet: "desserts",
  mithai: "desserts", meetha: "desserts", murgh: "chicken", jhinga: "prawn", shrimp: "prawn", anda: "egg", ande: "egg", noodle: "noodles",
  murga: "chicken", murgi: "chicken", chawal: "rice", machli: "fish", machhli: "fish", kekda: "crab", gosht: "mutton",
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
/** "300 ke andar", "300 se kam", "30 minute mein". */
const HINDI_LIMIT = String.raw`\s*(?:ke andar|ke andr|ke niche|ke neeche|se kam|tak)\b`;
const HINDI_TIME = new RegExp(String.raw`\b(\d{1,3})\s*(?:min|mins|minutes?)(?:${HINDI_LIMIT}|\s+(?:mein|me)\b)`);
const HINDI_PRICE = new RegExp(String.raw`(?:₹|\brs\.?)?\s*\b(\d{2,5})\s*(?:rs|rupees|rupaye|rupay|rupe)?${HINDI_LIMIT}`);
/** Asking for something they had before, instead of describing it. */
const AGAIN = /\b(?:(?:my|the|your|mera|mere) )?usual\b|\bsame (?:as (?:last time|before|always)|again|thing|order)\b|\b(?:last|previous) (?:time|order)\b|\b(?:reorder|order again)\b|\bhamesha (?:wala|wali|jaisa)\b|\b(?:wahi|phir se|fir se|pichla|pichli)\b/g;
const LAST_ONE = /\blast\b|\bprevious\b|\bpichl[ai]\b/;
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
    if (/^(spicy|spice|hot|teekha|teekhi|tikha|mirchi)$/.test(word)) out.maxSpice = 1;
    else if (isAllergen(word)) out.avoid.push(word);
    else if (!STOP.has(word)) out.unchecked.push(word);
  };
  const text = query.toLowerCase().replace(/['’]/g, "").replace(/(\d),(?=\d{3})/g, "$1")
    .replace(HINDI_TIME, (_, minutes) => { out.maxEta = Number(minutes); return " "; })
    .replace(HINDI_PRICE, (_, price) => { out.maxPrice = Number(price); return " "; })
    .replace(TIME_LIMIT, (_, minutes) => { out.maxEta = Number(minutes); return " "; })
    .replace(PRICE_LIMIT, (_, a, b, c) => { out.maxPrice = Number(a ?? b ?? c); return " "; })
    .replace(/\bnon[- ]?veg\w*/g, " ")
    .replace(new RegExp(String.raw`\ballergic to\s+([a-z]+)${ALSO}`, "g"), unwanted)
    .replace(/\b([a-z]+)\s+allerg(?:y|ies)\b/g, (all, word) => (isAllergen(word) ? unwanted("", word, "") : all))
    .replace(new RegExp(String.raw`\b(?:no|without|avoid|not|(?:cant|cannot|dont) (?:eat|have|want|like))\s+([a-z]+)${ALSO}`, "g"), unwanted)
    .replace(/\bbina\s+([a-z]+)(?:\s+(?:ke|wala|wali))?\b|\b([a-z]+)\s+(?:ke bina|(?:(?:nahi|nahin|nai|mat)(?:\s+(?:chahiye|dalna|daalna|dalo|ho|hona|khata|khati|khate))?|na\s+(?:dalna|daalna|dalo|ho)))\b/g,
      (_, before, after) => unwanted("", before ?? after, ""))
    .replace(/\b([a-z]+)[- ]free\b/g, (_, word) => unwanted("", word, ""));
  for (const w of words(text)) {
    if (/^(cheap|cheapest|affordable|sasta|saste|sasti)$/.test(w)) out.sort = "price";
    if (/^(fast|quick|quickly|fastest|asap|jaldi)$/.test(w)) out.sort = "eta";
    if (/^(veg|veggie|vegetarian)$/.test(w)) out.vegOnly = true;
    else if (/^\d+$/.test(w) || STOP.has(w) || /^(jaldi|sast[aei])$/.test(w)) continue;
    else if (w === "eggless") out.avoid.push("egg");
    else if (w === "vegan") {
      out.vegOnly = true;
      out.avoid.push("dairy");
    } else if (w === "jain") out.jain = true;
    else if (/^(spicy|teekha|teekhi|tikha|hot|fiery)$/.test(w)) out.minSpice = 4;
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
    dish_id: d.id, name: d.name, price: d.price, ...dishFacts(d), spice_level: d.spiceLevel, prep_minutes: d.prepMinutes,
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

// Names end in a number ("Chaat Hub 1"), which people rarely say.
const nameKeyOf = (name: string) => words(name).join(" ").replace(/^the /, "").replace(/ restaurant$/, "");
const withoutNumber = (key: string) => key.replace(/ \d+$/, "");
const squash = (key: string) => key.replace(/ /g, "");

/** The restaurants in one city that a name can mean. Another number is nearly always a branch elsewhere, so then the name alone decides. */
function findByName(name: string, entries: Entry[]) {
  const called = (toKey: (key: string) => string) => {
    const wanted = squash(toKey(nameKeyOf(name)));
    return entries.filter((e) => squash(toKey(nameKeyOf(e.restaurant.name))) === wanted);
  };
  const exact = called((k) => k);
  return exact.length ? exact : called(withoutNumber);
}

/** A restaurant named inside a sentence. "Chaat Hub 300 ke andar" is a price, not a number in the name. */
function nameInText(text: string, entries: Entry[]) {
  const keys = entries.map((e) => nameKeyOf(e.restaurant.name));
  const full = keys.find((k) => text.includes(` ${k} `));
  if (full) return full;
  for (const base of new Set(keys.map(withoutNumber))) {
    const found = new RegExp(` (${base}(?: \\d{1,3}(?! (?:m|mins?|minutes?|ke|se|tak|rs|rupees|people|persons?) ))?) `).exec(text);
    if (found) return found[1]!;
  }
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

  // A restaurant's name inside the query counts as naming the restaurant. So does "from
  // Spice House 7", which has the shape of a name here: a near match is offered, never swapped in.
  const queryText = ` ${words(input.query ?? "").join(" ")} `;
  const named = input.restaurant_name ?? nameInText(queryText, local) ??
    / from ((?:(?!in |under |within |below )[a-z]+ ){1,3}\d{1,3}) /.exec(queryText)?.[1];
  const namesakes = named ? findByName(named, local) : [];
  // The name is not a dish, however it was written.
  const typed = [named ?? "", ...namesakes.flatMap((e) => [e.restaurant.name, withoutNumber(nameKeyOf(e.restaurant.name))])]
    .map((n) => words(n).join("[^a-z0-9]+")).filter(Boolean)
    .reduce((text, name) => text.replace(new RegExp(`\\b${name}\\b`, "i"), " "), input.query ?? "");
  const query = typed.toLowerCase().replace(AGAIN, " "), again = query !== typed.toLowerCase();
  // "The usual" searches only what they have ordered before. The same checks apply: a recipe or an allergy may have changed.
  const past = again ? await pastDishes(user, LAST_ONE.test(typed.toLowerCase())) : [];
  const before = new Map(past.map((p) => [p.dish_id, p]));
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
  if (again && !past.length) return askFirst(user, limits, "This user has not ordered anything yet, so there is no usual to repeat. Tell them, and ask what they feel like.");
  if (noHint && !again) return askFirst(user, limits, undefined, (await pastDishes(user)).find(isUsual));
  // A dish is enough to choose between two restaurants of the same name.
  const askedForDish = again || (q.terms.length > 0 && !unknownOnly);
  // The other restaurants with the name of the one they chose: the first place to look when that one lacks the dish.
  const siblings = new Set(askedForDish ? namesakes.flatMap((n) => findByName(withoutNumber(nameKeyOf(n.restaurant.name)), local)).filter((e) => !namesakes.includes(e)).map((e) => e.restaurant.id) : []);
  const cuisineTerms = words(input.cuisine ?? "").filter((w) => !STOP.has(w)).map((w) => correct(canon(w), vocabulary));

  const left_out: SearchOutput["left_out"] = { diet: 0, allergens: {}, closed: 0, price: 0, spice: 0, eta: 0, rating: 0 };
  const results: SearchOutput["results"] = [];
  // Without a price limit in the request, dishes within the user's usual budget come first.
  const dear = (d: { price: number }) => filters.max_price === undefined && user.budget !== null && d.price > user.budget;
  const spare: (SearchOutput["alternatives"][number] & { score: number })[] = [];
  const overPrice: SearchOutput["alternatives"] = []; // fine apart from the price

  for (const { restaurant: r, dishes: menu } of local) {
    const nameMatches = !named || namesakes.some((e) => e.restaurant.id === r.id);
    const cuisine = words(r.cuisine).map(canon);
    const cuisineMatches = cuisineTerms.every((t) => cuisine.includes(t));
    const travel = travelMinutes(user, r);
    const matching: DishView[] = [];

    for (const d of menu) {
      const text = [...words(d.name).map(canon), ...cuisine];
      const hits = q.terms.filter((t) => text.includes(t)).length;
      const matches = nameMatches && cuisineMatches && !unknownOnly && hits === q.terms.length && (!again || before.has(d.id));
      const violation = findViolation(d, limits);
      const failed = failedFilter(d, travel, filters);
      const lowRated = input.min_rating !== undefined && r.rating < input.min_rating;

      if (!violation && !failed && !lowRated && r.isOpen) {
        if (matches) matching.push(dishView(d, travel));
        else {
          const sameCuisine = cuisineTerms.length > 0 && cuisineMatches;
          spare.push({
            ...dishView(d, travel), restaurant_id: r.id, restaurant_name: r.name, cuisine: r.cuisine,
            score: (siblings.has(r.id) && hits === q.terms.length && !again ? 100 : 0) + hits * 10 + (sameCuisine ? 10 : 0) + d.rating + r.rating / 5 - (dear(d) ? 6 : 0),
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
  const times = (d: DishView) => before.get(d.dish_id)?.times ?? 0;
  if (again) for (const r of results) r.matching_dishes.sort((a, b) => times(b) - times(a));
  results.sort((a, b) => {
    if (again) return times(first(b)) - times(first(a));
    switch (sortBy) {
      case "price": return first(a).price - first(b).price;
      case "eta": return first(a).eta_minutes - first(b).eta_minutes;
      case "rating": return b.rating - a.rating;
      default: return Number(dear(first(a))) - Number(dear(first(b))) || (b.rating + first(b).rating - first(b).eta_minutes / 20) - (a.rating + first(a).rating - first(a).eta_minutes / 20);
    }
  });

  // Two of the same name, and no dish to choose by, or a number that is neither. No results, so that no model can pick one by itself.
  const otherNumber = named && /\d$/.test(nameKeyOf(named)) && namesakes.length > 0 && !namesakes.some((e) => squash(nameKeyOf(e.restaurant.name)) === squash(nameKeyOf(named)));
  const noSuchNumber = otherNumber ? ` There is no "${named}" in ${user.city}. Tell the user that in a few words.` : "";
  if (namesakes.length > 1 && results.length > 1 && (!askedForDish || otherNumber)) {
    return {
      ...askFirst(user, limits, `${results.length} restaurants in ${user.city} have the name "${withoutNumber(nameKeyOf(named!))}": ${results.map((r) => `${r.name} (${r.cuisine})`).join(" and ")}. ` +
        "Ask the user which one they mean, and say what each serves. Do not choose for them. Then search again with its full name." + noSuchNumber),
      applied_filters: applied(filters, input.min_rating), left_out,
      did_you_mean: results.map(({ restaurant_id, name, cuisine }) => ({ restaurant_id, name, cuisine })),
    };
  }

  const nameFound = !named || namesakes.length > 0;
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

  const places = namesakes.map((e) => e.restaurant.name).join(" or ");
  const elsewhere = alternatives.find((a) => siblings.has(a.restaurant_id) && q.terms.every((t) => words(a.name).map(canon).includes(t)));
  return {
    results: results.slice(0, input.limit ?? 6),
    message: explain(results.length, left_out, alternatives.length, nameFound ? undefined : named, user.city, limits, places) +
      (elsewhere ? ` ${elsewhere.restaurant_name}, another restaurant with that name here, has ${elsewhere.name} for ₹${elsewhere.price}. Ask the user if they want it from there. Add nothing until they agree.` : "") +
      (again && results.length ? ` These are dishes the user has ordered before. Most often: ${habit(before.get(first(results[0]!).dish_id)!)}.` : "") +
      (results.length > 1 && namesakes.length > 1 ? ` ${places} share a name and both have this. ${results[0]!.name} is the better match. Use it without asking, and tell the user which one you chose.`
        : results.length && namesakes.length > 1 ? ` Of the restaurants called "${named}" here, only ${results[0]!.name} can serve this. Use it without asking, and call it by that name.`
        : otherNumber ? ` The one here is ${places}. Use it without asking, and call it by that name.` : "") + noSuchNumber +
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
const habit = (d: PastDish) => `${d.name} from ${d.restaurant}, ordered ${d.times === 1 ? "once" : `${d.times} times`}, ${d.quantity} last time`;

const askFirst = (user: User, limits: Limits, message?: string, usual?: PastDish): SearchOutput => ({
  results: [], alternatives: [], did_you_mean: [], applied_filters: {},
  left_out: { diet: 0, allergens: {}, closed: 0, price: 0, spice: 0, eta: 0, rating: 0 },
  message: message ?? "The request does not say what kind of food. Ask the user one short question, such as which dish or cuisine they feel like. Do not choose for them." +
    (usual ? ` You could ask if they want their usual: ${habit(usual)}.` : ""),
  user_limits: limitsView(user, limits),
});

function explain(
  found: number, out: SearchOutput["left_out"], alternatives: number, missingName: string | undefined, city: string, limits: Limits, places: string,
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
  const why = reasons.length ? `Dishes matched but none can be offered: ${reasons.join("; ")}.` : `Nothing ${places ? `at ${places}` : `on sale in ${city}`} matches.`;
  return `${why} ${alternatives ? "Tell the user why and offer something from alternatives." : "Tell the user why and ask which limit to change."}`;
}

const findViolationText = (allergen: string, n: number, limits: Limits) =>
  findViolation({ name: "", allergens: [], vegType: "veg", jainFriendly: true }, limits)?.kind === "unverifiable"
    ? `Twiggy has no data on ${allergen}, so ${n} cannot be confirmed safe`
    : `${n} contain ${allergen}`;

export async function getMenu(user: User, input: MenuInput) {
  const id = input.restaurant_id.trim().toUpperCase();
  const all = await catalogue();
  const byId = all.find((e) => e.restaurant.id === id);
  const named = byId ? [] : findByName(input.restaurant_id, all.filter((e) => e.restaurant.city === user.city));
  if (named.length > 1) {
    throw new AppError("INVALID_INPUT", `${named.length} restaurants have that name: ${named.map(({ restaurant: r }) => `${r.name}, ${r.cuisine} (${r.id})`).join("; ")}. Ask the user which one, or use its id.`);
  }
  const entry = byId ?? named[0];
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

export type Idea = { label: string; say: string };

/** Opening ideas for a new chat: their usual, what suits the hour and the weather, and only what they can really order. */
export async function ideasFor(user: User, moment: Moment): Promise<Idea[]> {
  const ideas: Idea[] = [], idea = (say: string, label = say) => ideas.push({ label, say });
  const canOrder = async (query: string, restaurant_name?: string) => (await searchRestaurants(user, { query, restaurant_name, limit: 1 })).results.length > 0;

  const usual = (await pastDishes(user)).find(isUsual);
  if (usual && (await canOrder("usual", usual.restaurant))) idea(`My usual from ${usual.restaurant}`, `Your usual from ${usual.restaurant}?`);

  const cravings = cravingsFor(moment), taken = new Set(usual && [usual.name.replace(/ \(.*\)$/, "")]);
  for (const list of [cravings.weather.length ? cravings.weather : cravings.time, cravings.time]) {
    for (const { dish, why } of list) {
      if (taken.has(dish) || !(await canOrder(dish))) continue;
      taken.add(dish);
      idea(`${dish} ${why}`);
      break;
    }
  }
  if (await canOrder("spicy under 300")) idea("Something spicy under ₹300");
  // A quiet moment, or strict limits: fall back to the best places nearby.
  for (const r of ideas.length < 4 ? (await searchRestaurants(user, { limit: 4 })).results : []) {
    if (ideas.length < 4) idea(`Something from ${r.name}`);
  }
  return ideas;
}
