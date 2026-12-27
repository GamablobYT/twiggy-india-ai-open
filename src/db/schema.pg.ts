import {
  boolean, doublePrecision, index, integer, json, jsonb, pgTable, primaryKey, text, timestamp, uuid,
} from "drizzle-orm/pg-core";
import type { ChatContent, OrderLine, PendingOrder } from "./types";

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Null for users created by the eval token endpoint: they cannot log in. */
  email: text("email").unique(),
  passwordHash: text("password_hash"),
  name: text("name").notNull(),
  address: text("address").notNull(),
  city: text("city").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  diet: text("diet", { enum: ["veg", "jain", "eggetarian", "nonveg"] }).notNull(),
  allergens: text("allergens").array().notNull(),
  budget: integer("budget"),
  createdAt: at("created_at").notNull().defaultNow(),
});

/** Browser sessions and MCP bearer tokens. Only a SHA-256 of the secret is stored. */
export const credentials = pgTable("credentials", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["session", "mcp", "genie"] }).notNull(),
  expiresAt: at("expires_at").notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("credentials_user").on(t.userId)]);

export const restaurants = pgTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").notNull(),
  /** Untrusted text. Kept for the record and never sent to a model or client. */
  description: text("description").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  rating: doublePrecision("rating").notNull(),
  openHours: text("open_hours").notNull(),
  isOpen: boolean("is_open").notNull(),
  priceBand: integer("price_band").notNull(),
}, (t) => [index("restaurants_city").on(t.city)]);

export const dishes = pgTable("dishes", {
  id: text("id").primaryKey(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  name: text("name").notNull(),
  vegType: text("veg_type", { enum: ["veg", "egg", "nonveg"] }).notNull(),
  jainFriendly: boolean("jain_friendly").notNull(),
  spiceLevel: integer("spice_level").notNull(),
  allergens: text("allergens").array().notNull(),
  price: integer("price").notNull(),
  prepMinutes: integer("prep_minutes").notNull(),
  rating: doublePrecision("rating").notNull(),
}, (t) => [index("dishes_restaurant").on(t.restaurantId)]);

/** One cart per user, from one restaurant. The row is also the lock for cart changes. */
export const carts = pgTable("carts", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  /** Extra limits for this order only. They add to the profile and never relax it. */
  avoidAllergens: text("avoid_allergens").array().notNull(),
  vegOnly: boolean("veg_only").notNull().default(false),
  /** From the latest search: a dish picked afterwards is held to what was asked for. */
  searchAvoid: text("search_avoid").array().notNull().default([]),
  searchMaxPrice: integer("search_max_price"),
  searchedAt: at("searched_at"),
});

export const cartItems = pgTable("cart_items", {
  userId: uuid("user_id").notNull().references(() => carts.userId, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.dishId] })]);

export const confirmations = pgTable("confirmations", {
  id: uuid("id").primaryKey().defaultRandom(),
  tokenHash: text("token_hash").notNull().unique(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** Fingerprint of everything the user was shown: items, prices, address, limits. */
  cartHash: text("cart_hash").notNull(),
  total: integer("total").notNull(),
  /** 2 means the user has been asked again about a large or over-budget order. */
  level: integer("level").notNull(),
  expiresAt: at("expires_at").notNull(),
  usedAt: at("used_at"),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("confirmations_user").on(t.userId)]);

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  /** Unique: one confirmation can never create two orders. */
  confirmationId: uuid("confirmation_id").notNull().unique().references(() => confirmations.id),
  items: jsonb("items").$type<OrderLine[]>().notNull(),
  total: integer("total").notNull(),
  address: text("address").notNull(),
  etaMinutes: integer("eta_minutes").notNull(),
  // The simulator fixes the whole timeline when the order is placed.
  placedAt: at("placed_at").notNull(),
  acceptedAt: at("accepted_at").notNull(),
  preparingAt: at("preparing_at").notNull(),
  outForDeliveryAt: at("out_for_delivery_at").notNull(),
  deliveredAt: at("delivered_at").notNull(),
  cancelledAt: at("cancelled_at"),
}, (t) => [index("orders_user_placed").on(t.userId, t.placedAt)]);

/** An order that friends add to from a shared link. The dishes stay with the host's cart until it is ordered. */
export const groups = pgTable("groups", {
  /** The secret part of the link. */
  id: text("id").primaryKey(),
  hostId: uuid("host_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  createdAt: at("created_at").notNull().defaultNow(),
  /** The host said that's everyone. */
  lockedAt: at("locked_at"),
  endedAt: at("ended_at"),
  orderId: text("order_id").references(() => orders.id),
}, (t) => [index("groups_host").on(t.hostId)]);

/** A friend in a group order. They have no account, only a cookie. */
export const groupMembers = pgTable("group_members", {
  id: uuid("id").primaryKey().defaultRandom(),
  groupId: text("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  name: text("name").notNull(),
  diet: text("diet", { enum: ["veg", "jain", "eggetarian", "nonveg"] }).notNull(),
  allergens: text("allergens").array().notNull(),
  /** When they said they had finished choosing. */
  doneAt: at("done_at"),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("group_members_group").on(t.groupId)]);

export const groupItems = pgTable("group_items", {
  memberId: uuid("member_id").notNull().references(() => groupMembers.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.memberId, t.dishId] })]);

export const chats = pgTable("chats", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** The preview waiting for this user's yes. Code sets and clears it, never the model. */
  pending: jsonb("pending").$type<PendingOrder>(),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [index("chats_user").on(t.userId, t.createdAt)]);

/** The model's own transcript. Rows are only ever added: Claude rejects edited history. */
export const chatMessages = pgTable("chat_messages", {
  chatId: uuid("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull(),
  role: text("role", { enum: ["user", "assistant", "system"] }).notNull(),
  // Not jsonb: that reorders keys, and Claude must get its earlier messages back exactly as they were.
  content: json("content").$type<ChatContent>().notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.chatId, t.seq] })]);

/** What the owner chose in the dev panel, over the values in .env. */
export const settings = pgTable("settings", {
  name: text("name").primaryKey(),
  value: text("value").notNull(),
});

/** How often something was asked for lately. The key is a hash, so no address or email is kept. */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetsAt: at("resets_at").notNull(),
});
