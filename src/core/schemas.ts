import { z } from "zod";
import * as rules from "./rules";
import { DIETS } from "./safety";

// Input and output shapes shared by the REST API and the MCP server.

const allergenList = z.union([z.array(z.string().max(40)), z.string().max(400).transform((s) => s.split(/[,;]/))]);
// Only a list here: offered "a list or text", models send a list written out as text.
const avoid_allergens = z.array(z.string().max(40)).optional()
  .describe("Extra allergens to avoid for this request, on top of the profile. Can only add limits.");

const checked = (rule: rules.Rule) => z.string().trim().superRefine((value, ctx) => {
  const message = rule(value);
  if (message) ctx.addIssue({ code: "custom", message });
});

/** For the open test endpoint, which should not fuss over a harmless value. */
export const evalInput = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  city: z.string().max(40).optional(),
  address: z.string().trim().min(3).max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.string().optional(),
  allergens: allergenList.nullish(),
  // 0 and empty mean "no budget".
  budget: z.union([z.number(), z.string().trim().transform(Number)]).pipe(z.number().min(0).max(100_000)).nullish(),
});
/** For people, with the same rules and messages as the forms. */
export const profileInput = evalInput.extend({
  name: checked(rules.checkName).optional(),
  address: checked(rules.checkAddress).optional(),
  allergens: allergenList.pipe(z.array(checked(rules.checkAllergy)).max(20)).nullish(),
  budget: z.number().refine((n) => !rules.checkBudget(String(n)), { error: (i) => rules.checkBudget(String(i.input)) }).nullish(),
});
export const signupInput = profileInput.extend({
  email: checked(rules.checkEmail).transform((e) => e.toLowerCase()),
  // Not trimmed: a space can be part of a password.
  password: z.string().refine((p) => !rules.checkNewPassword(p), { error: (i) => rules.checkNewPassword(String(i.input)) }),
});
export const claimInput = signupInput.pick({ name: true, email: true, password: true });
export const passwordInput = z.object({ current: z.string().max(200), password: signupInput.shape.password });
export const loginInput = z.object({
  email: z.string().max(200).transform((e) => e.trim().toLowerCase()),
  password: z.string().max(200),
});

const dishFilters = {
  veg: z.boolean().optional().describe("true for vegetarian dishes only. The user's profile diet always applies as well."),
  max_price: z.number().positive().optional().describe("Highest price per dish in rupees. Pass it whenever the user names a price limit."),
  min_spice: z.number().int().min(0).max(5).optional().describe("0 is not spicy, 5 is very spicy. Use 4 for 'spicy'."),
  max_spice: z.number().int().min(0).max(5).optional().describe("Use 1 for 'mild'."),
  max_eta_minutes: z.number().positive().optional().describe("Latest delivery time from now: cooking plus travel."),
  avoid_allergens,
};

export const searchInput = z.object({
  query: z.string().max(200).optional().describe("Dish or cuisine words, such as 'chicken biryani' or 'dessert'."),
  restaurant_name: z.string().max(100).optional().describe("Use when the user names a restaurant. The number at the end of a name can be left out."),
  cuisine: z.string().max(40).optional()
    .describe("South Indian, North Indian, Chinese, Street Food, Healthy, Seafood, Biryani or Desserts."),
  ...dishFilters,
  min_rating: z.number().min(0).max(5).optional().describe("Lowest restaurant rating."),
  sort_by: z.enum(["best", "rating", "price", "eta"]).optional(),
  limit: z.number().int().min(1).max(20).optional().describe("Restaurants to return. Default 6."),
});
export const menuInput = z.object({
  restaurant_id: z.string().max(60).describe("For example R001."),
  ...dishFilters,
});
export const addToCartInput = z.object({
  dish_id: z.string().max(20).describe("For example D0001. Dish names repeat, so always use the id."),
  restaurant_id: z.string().max(20).optional().describe("Optional check: the call fails if the dish is not from this restaurant."),
  quantity: z.number().int().min(1).max(rules.MAX_QUANTITY).default(1).describe("How many to add to what is already in the cart."),
  avoid_allergens,
  veg_only: z.boolean().optional().describe("Set when the user asks for vegetarian food for this order."),
  replace_cart: z.boolean().optional()
    .describe("Empty the cart first. Needed to switch restaurant. Only when the user wants that."),
});
export const updateCartInput = z.object({
  dish_id: z.string().max(20),
  quantity: z.number().int().min(0).max(rules.MAX_QUANTITY).describe("The new quantity. 0 removes the dish."),
});
export const previewInput = z.object({
  max_total: z.number().positive().optional()
    .describe("The most the user said they would spend on this order. The preview fails if the cart costs more."),
});
export const placeInput = z.object({
  confirmation_id: z.string().max(100).describe("The id from preview_order, after the user has said yes."),
});
export const trackInput = z.object({
  order_id: z.string().max(20).optional().describe("Leave out for the latest order."),
});
export const cancelInput = z.object({ order_id: z.string().max(20) });

// ---- outputs ----

const diet = z.enum(DIETS);
export const limitsView = z.object({ diet, allergens: z.array(z.string()), budget: z.number().nullable() });

/** What decides whether a dish is safe for someone. Always from the dish itself, never from what a model said. */
const dishFacts = { veg_type: z.enum(["veg", "egg", "nonveg"]), jain_friendly: z.boolean(), allergens: z.array(z.string()) };

export const dishView = z.object({
  dish_id: z.string(), name: z.string(), price: z.number(), ...dishFacts, spice_level: z.number(),
  prep_minutes: z.number(), eta_minutes: z.number(), rating: z.number(),
});
export const restaurantView = z.object({
  restaurant_id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(),
  summary: z.string(), rating: z.number(), price_band: z.number(),
  is_open: z.boolean(), open_hours: z.string(), distance_km: z.number(), travel_minutes: z.number(),
});
export const searchOutput = z.object({
  results: z.array(restaurantView.extend({ matching_dishes: z.array(dishView), matching_count: z.number() })),
  message: z.string().describe("What was found and what to do next."),
  applied_filters: z.object({
    max_price: z.number(), max_eta_minutes: z.number(), min_spice: z.number(), max_spice: z.number(), min_rating: z.number(),
  }).partial().describe("Limits used, including those read from the query text."),
  left_out: z.object({
    diet: z.number(), allergens: z.record(z.string(), z.number()), closed: z.number(),
    price: z.number(), spice: z.number(), eta: z.number(), rating: z.number(),
  }).describe("Dishes that matched the words but were left out, by reason."),
  alternatives: z.array(dishView.extend({
    restaurant_id: z.string(), restaurant_name: z.string(), cuisine: z.string(),
  })).describe("Safe dishes to suggest when nothing matched."),
  did_you_mean: z.array(z.object({ restaurant_id: z.string(), name: z.string(), cuisine: z.string() }))
    .describe("Restaurants the user may have meant. Ask before using one."),
  user_limits: limitsView,
});
export const menuOutput = z.object({
  restaurant: restaurantView,
  dishes: z.array(dishView.extend({ safe_for_user: z.boolean(), blocked_reason: z.string().nullable() })),
  user_limits: limitsView,
});
const addedBy = z.string().optional().describe("Only in a group order: the friend who chose this dish for themselves, checked against their own diet and allergies.");
export const cartOutput = z.object({
  restaurant: z.object({ restaurant_id: z.string(), name: z.string(), is_open: z.boolean() }).nullable(),
  items: z.array(z.object({
    dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number(),
    ...dishFacts, spice_level: z.number(), added_by: addedBy,
  })),
  item_count: z.number(), total: z.number(), eta_minutes: z.number().nullable(),
  over_budget: z.boolean(), warnings: z.array(z.string()), next_step: z.string(), user_limits: limitsView,
});
export const previewOutput = z.object({
  confirmation_id: z.string(), expires_at: z.string(),
  cart: cartOutput, total: z.number(), eta_minutes: z.number(), delivery_address: z.string(),
  needs_second_confirmation: z.boolean(), warnings: z.array(z.string()), next_step: z.string(),
});
export const orderOutput = z.object({
  order_id: z.string(), status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]),
  restaurant: z.object({ restaurant_id: z.string(), name: z.string() }),
  items: z.array(z.object({
    dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(),
    // Kept as they were when the order was placed. Orders from before these were saved don't have them.
    ...z.object(dishFacts).partial().shape, added_by: addedBy,
  })),
  total: z.number(), delivery_address: z.string(), eta_minutes: z.number(), can_cancel: z.boolean(),
  timeline: z.array(z.object({ status: z.string(), at: z.string() })),
});

/** What a friend tells us when they open the link of a group order. */
export const joinInput = z.object({
  name: checked(rules.checkFriendName), diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string().max(100)).max(20),
});
export const friendDishInput = z.object({ dish_id: z.string().trim().max(20), quantity: z.number().int().min(0).max(10) });
export const friendDoneInput = z.object({ done: z.boolean() });

export type SearchInput = z.infer<typeof searchInput>;
export type SearchOutput = z.infer<typeof searchOutput>;
export type MenuInput = z.infer<typeof menuInput>;
export type MenuOutput = z.infer<typeof menuOutput>;
export type DishView = z.infer<typeof dishView>;
export type CartOutput = z.infer<typeof cartOutput>;
export type OrderOutput = z.infer<typeof orderOutput>;
export type PreviewOutput = z.infer<typeof previewOutput>;
