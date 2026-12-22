// Any model can be on the other end of /mcp, including small ones that send
// "300" for 300, null for "not given", or maxPrice for max_price. What they mean
// is clear, so it is understood. What is not clear is reported, never dropped.

/** Other names for each argument, in lower case and without _ or -. */
const ALIASES: Record<string, string[]> = {
  query: ["q", "search", "searchquery", "searchterm", "text", "keyword", "keywords", "dishname", "dish", "food"],
  restaurant_name: ["restaurant", "name"],
  restaurant_id: ["id", "restaurant", "restaurantname"],
  cuisine: ["cuisinetype", "category"],
  dish_id: ["id", "dish", "item", "itemid", "menuitemid", "productid"],
  order_id: ["id", "order"],
  confirmation_id: ["id", "confirmation", "confirmationcode", "confirmid", "confirmationtoken"],
  quantity: ["qty", "count", "number"],
  max_price: ["price", "pricemax", "maximumprice", "priceunder", "pricelimit", "budget", "maxbudget"],
  max_total: ["budget", "maxbudget", "maxprice", "limit", "totallimit"],
  max_eta_minutes: ["eta", "maxeta", "etaminutes", "maxdeliverytime", "deliverytime", "maxtime", "maxminutes", "maxdeliveryminutes"],
  min_rating: ["rating", "minimumrating"],
  min_spice: ["spice", "spicelevel", "minspicelevel"],
  max_spice: ["maxspicelevel"],
  veg: ["vegetarian", "isveg", "vegonly"],
  veg_only: ["veg", "vegetarian", "isveg"],
  avoid_allergens: ["allergens", "allergies", "allergy", "avoid", "exclude", "excludeallergens", "allergensavoid"],
  sort_by: ["sort", "orderby"],
  replace_cart: ["replace", "clearcart"],
};
const NUMBERS = new Set(["quantity", "max_price", "max_total", "max_eta_minutes", "min_rating", "min_spice", "max_spice", "limit"]);
const BOOLEANS = new Set(["veg", "veg_only", "replace_cart"]);
const BLANK = new Set(["", "null", "undefined", "n/a"]);

const plain = (key: string) => key.toLowerCase().replace(/[_\-\s]/g, "");

function readValue(field: string, value: unknown): unknown {
  // '["dairy"]' and "dairy, egg" are both lists.
  if (field === "avoid_allergens" && typeof value === "string") return value.replace(/[[\]"'`]/g, "").split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  if (typeof value !== "string") return value;
  const text = value.trim().replace(/^["'`]+|["'`]+$/g, "");
  if (NUMBERS.has(field)) {
    // "₹1,500", "300 rupees" and "30 min" each hold one number. Anything else is left to fail.
    const found = text.replace(/(\d),(?=\d)/g, "$1").match(/-?\d+(\.\d+)?/g);
    return found?.length === 1 ? Number(found[0]) : value;
  }
  if (BOOLEANS.has(field)) return /^(true|yes|1)$/i.test(text) ? true : /^(false|no|0)$/i.test(text) ? false : value;
  if (field === "dish_id") return text.replace(/^d?0*(\d{1,4})$/i, (_, n: string) => `D${n.padStart(4, "0")}`);
  if (field === "restaurant_id") return text.replace(/^r?0*(\d{1,3})$/i, (_, n: string) => `R${n.padStart(3, "0")}`);
  return text;
}

/** Matches what was sent to the fields a tool really has. `ignored` lists what matched none of them. */
export function readArguments(sent: Record<string, unknown>, fields: string[]) {
  const args: Record<string, unknown> = {};
  const ignored: string[] = [];
  const exact = new Map(fields.map((f) => [plain(f), f]));
  // Exact names first, so an alias can never overwrite one.
  const entries = Object.entries(sent).sort(([a], [b]) => Number(exact.has(plain(b))) - Number(exact.has(plain(a))));
  for (const [key, raw] of entries) {
    if (raw === null || raw === undefined || (typeof raw === "string" && BLANK.has(raw.trim().toLowerCase()))) continue;
    const field = exact.get(plain(key)) ?? fields.find((f) => !(f in args) && ALIASES[f]?.includes(plain(key)));
    if (!field || field in args) ignored.push(key);
    else args[field] = readValue(field, raw);
  }
  if (typeof args.limit === "number") args.limit = Math.min(20, Math.max(1, Math.round(args.limit)));
  return { args, ignored };
}

export const mentionsAddress = (keys: string[]) => keys.some((k) => /address|location|deliverto|street|pincode/.test(plain(k)));
