import { z } from "zod";
import { DIETS } from "./safety";

// Input and output shapes shared by the REST API and the MCP server.

const allergenList = z.union([z.array(z.string().max(40)), z.string().max(400).transform((s) => s.split(/[,;]/))]);
const avoid_allergens = allergenList.optional()
  .describe("Extra allergens to avoid for this request, on top of the profile. Can only add limits.");

export const profileInput = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  city: z.string().max(40).optional(),
  address: z.string().trim().min(3).max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.string().optional(),
  allergens: allergenList.nullish(),
  budget: z.number().positive().max(100_000).nullish(),
});
export const signupInput = profileInput.extend({
  email: z.email().max(200).transform((e) => e.toLowerCase()),
  password: z.string().min(8).max(200),
});
export const loginInput = z.object({
  email: z.string().max(200).transform((e) => e.trim().toLowerCase()),
  password: z.string().max(200),
});

const dishFilters = {
  veg: z.boolean().optional().describe("true for vegetarian dishes only. The user's profile diet always applies as well."),
  max_price: z.number().positive().optional().describe("Highest price per dish in rupees."),
  min_spice: z.number().int().min(0).max(5).optional().describe("0 is not spicy, 5 is very spicy. Use 4 for 'spicy'."),
  max_spice: z.number().int().min(0).max(5).optional().describe("Use 1 for 'mild'."),
  max_eta_minutes: z.number().positive().optional().describe("Latest delivery time from now: cooking plus travel."),
  avoid_allergens,
};

export const searchInput = z.object({
  query: z.string().max(200).optional().describe("Dish or cuisine words, such as 'chicken biryani' or 'dessert'."),
  restaurant_name: z.string().max(100).optional().describe("Use when the user names a restaurant."),
  cuisine: z.string().max(40).optional()
    .describe("South Indian, North Indian, Chinese, Street Food, Healthy, Seafood, Biryani or Desserts."),
  ...dishFilters,
  min_rating: z.number().min(0).max(5).optional().describe("Lowest restaurant rating."),
  sort_by: z.enum(["best", "rating", "price", "eta"]).optional(),
  limit: z.number().int().min(1).max(20).optional().describe("Restaurants to return. Default 6."),
});
export const menuInput = z.object({
  restaurant_id: z.string().max(20).describe("For example R001."),
  ...dishFilters,
});
export const addToCartInput = z.object({
  dish_id: z.string().max(20).describe("For example D0001. Dish names repeat, so always use the id."),
  quantity: z.number().int().min(1).max(50).default(1).describe("How many to add to what is already in the cart."),
  avoid_allergens,
  veg_only: z.boolean().optional().describe("Set when the user asks for vegetarian food for this order."),
  replace_cart: z.boolean().optional()
    .describe("Empty the cart first. Needed to switch restaurant. Only when the user wants that."),
});
export const updateCartInput = z.object({
  dish_id: z.string().max(20),
  quantity: z.number().int().min(0).max(50).describe("The new quantity. 0 removes the dish."),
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

export const dishView = z.object({
  dish_id: z.string(), name: z.string(), price: z.number(),
  veg_type: z.enum(["veg", "egg", "nonveg"]), jain_friendly: z.boolean(),
  spice_level: z.number(), allergens: z.array(z.string()),
  prep_minutes: z.number(), eta_minutes: z.number(), rating: z.number(),
});
export const restaurantView = z.object({
  restaurant_id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(),
  summary: z.string(), rating: z.number(), price_band: z.number(),
  is_open: z.boolean(), open_hours: z.string(), distance_km: z.number(), travel_minutes: z.number(),
});
export const searchOutput = z.object({
  results: z.array(restaurantView.extend({ matching_dishes: z.array(dishView), matching_count: z.number() })),
  message: z.string(),
  left_out: z.object({
    diet: z.number(), allergens: z.record(z.string(), z.number()), closed: z.number(),
    price: z.number(), spice: z.number(), eta: z.number(), rating: z.number(),
  }).describe("Dishes that matched the words but were left out, by reason."),
  alternatives: z.array(dishView.extend({
    restaurant_id: z.string(), restaurant_name: z.string(), cuisine: z.string(),
  })).describe("Safe dishes to suggest when nothing matched."),
  did_you_mean: z.array(z.object({ restaurant_id: z.string(), name: z.string(), cuisine: z.string() }))
    .describe("Close restaurant names. Ask the user before using one."),
  user_limits: limitsView,
});
export const menuOutput = z.object({
  restaurant: restaurantView,
  dishes: z.array(dishView.extend({ safe_for_user: z.boolean(), blocked_reason: z.string().nullable() })),
  user_limits: limitsView,
});
export const cartOutput = z.object({
  restaurant: z.object({ restaurant_id: z.string(), name: z.string(), is_open: z.boolean() }).nullable(),
  items: z.array(z.object({
    dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number(),
    veg_type: z.string(), spice_level: z.number(), allergens: z.array(z.string()),
  })),
  item_count: z.number(), total: z.number(), eta_minutes: z.number().nullable(),
  over_budget: z.boolean(), user_limits: limitsView,
});
export const previewOutput = z.object({
  confirmation_id: z.string(), expires_at: z.string(),
  cart: cartOutput, total: z.number(), eta_minutes: z.number(), delivery_address: z.string(),
  needs_second_confirmation: z.boolean(), warnings: z.array(z.string()), next_step: z.string(),
});
export const orderOutput = z.object({
  order_id: z.string(), status: z.enum(["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]),
  restaurant: z.object({ restaurant_id: z.string(), name: z.string() }),
  items: z.array(z.object({ dish_id: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number() })),
  total: z.number(), delivery_address: z.string(), eta_minutes: z.number(), can_cancel: z.boolean(),
  timeline: z.array(z.object({ status: z.string(), at: z.string() })),
});

export type SearchInput = z.infer<typeof searchInput>;
export type SearchOutput = z.infer<typeof searchOutput>;
export type MenuInput = z.infer<typeof menuInput>;
export type DishView = z.infer<typeof dishView>;
export type CartOutput = z.infer<typeof cartOutput>;
export type OrderOutput = z.infer<typeof orderOutput>;
export type PreviewOutput = z.infer<typeof previewOutput>;
