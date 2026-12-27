import { randomUUID } from "node:crypto";
import { index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { ChatContent, OrderLine, PendingOrder } from "./types";

// The same tables as schema.pg.ts, for local development. tables.ts fails to
// compile if a column's type differs between the two.
const at = (name: string) => integer(name, { mode: "timestamp_ms" });
const now = () => new Date();
const list = (name: string) => text(name, { mode: "json" }).$type<string[]>();

export const users = sqliteTable("users", {
  id: text("id").primaryKey().$defaultFn(randomUUID),
  /** Null for users created by the eval token endpoint: they cannot log in. */
  email: text("email").unique(),
  passwordHash: text("password_hash"),
  name: text("name").notNull(),
  address: text("address").notNull(),
  city: text("city").notNull(),
  lat: real("lat").notNull(),
  lng: real("lng").notNull(),
  diet: text("diet", { enum: ["veg", "jain", "eggetarian", "nonveg"] }).notNull(),
  allergens: list("allergens").notNull(),
  budget: integer("budget"),
  createdAt: at("created_at").notNull().$defaultFn(now),
});

/** Browser sessions and MCP bearer tokens. Only a SHA-256 of the secret is stored. */
export const credentials = sqliteTable("credentials", {
  id: text("id").primaryKey().$defaultFn(randomUUID),
  tokenHash: text("token_hash").notNull().unique(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["session", "mcp", "genie"] }).notNull(),
  expiresAt: at("expires_at").notNull(),
  createdAt: at("created_at").notNull().$defaultFn(now),
}, (t) => [index("credentials_user").on(t.userId)]);

export const restaurants = sqliteTable("restaurants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  city: text("city").notNull(),
  cuisine: text("cuisine").notNull(),
  /** Untrusted text. Kept for the record and never sent to a model or client. */
  description: text("description").notNull(),
  lat: real("lat").notNull(),
  lng: real("lng").notNull(),
  rating: real("rating").notNull(),
  openHours: text("open_hours").notNull(),
  isOpen: integer("is_open", { mode: "boolean" }).notNull(),
  priceBand: integer("price_band").notNull(),
}, (t) => [index("restaurants_city").on(t.city)]);

export const dishes = sqliteTable("dishes", {
  id: text("id").primaryKey(),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  name: text("name").notNull(),
  vegType: text("veg_type", { enum: ["veg", "egg", "nonveg"] }).notNull(),
  jainFriendly: integer("jain_friendly", { mode: "boolean" }).notNull(),
  spiceLevel: integer("spice_level").notNull(),
  allergens: list("allergens").notNull(),
  price: integer("price").notNull(),
  prepMinutes: integer("prep_minutes").notNull(),
  rating: real("rating").notNull(),
}, (t) => [index("dishes_restaurant").on(t.restaurantId)]);

/** One cart per user, from one restaurant. The row is also the lock for cart changes. */
export const carts = sqliteTable("carts", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").references(() => restaurants.id),
  /** Extra limits for this order only. They add to the profile and never relax it. */
  avoidAllergens: list("avoid_allergens").notNull(),
  vegOnly: integer("veg_only", { mode: "boolean" }).notNull().default(false),
  /** From the latest search: a dish picked afterwards is held to what was asked for. */
  searchAvoid: list("search_avoid").notNull().default([]),
  searchMaxPrice: integer("search_max_price"),
  searchedAt: at("searched_at"),
});

export const cartItems = sqliteTable("cart_items", {
  userId: text("user_id").notNull().references(() => carts.userId, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.userId, t.dishId] })]);

export const confirmations = sqliteTable("confirmations", {
  id: text("id").primaryKey().$defaultFn(randomUUID),
  tokenHash: text("token_hash").notNull().unique(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** Fingerprint of everything the user was shown: items, prices, address, limits. */
  cartHash: text("cart_hash").notNull(),
  total: integer("total").notNull(),
  /** 2 means the user has been asked again about a large or over-budget order. */
  level: integer("level").notNull(),
  expiresAt: at("expires_at").notNull(),
  usedAt: at("used_at"),
  createdAt: at("created_at").notNull().$defaultFn(now),
}, (t) => [index("confirmations_user").on(t.userId)]);

export const orders = sqliteTable("orders", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  /** Unique: one confirmation can never create two orders. */
  confirmationId: text("confirmation_id").notNull().unique().references(() => confirmations.id),
  items: text("items", { mode: "json" }).$type<OrderLine[]>().notNull(),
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
export const groups = sqliteTable("groups", {
  /** The secret part of the link. */
  id: text("id").primaryKey(),
  hostId: text("host_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  restaurantId: text("restaurant_id").notNull().references(() => restaurants.id),
  createdAt: at("created_at").notNull().$defaultFn(now),
  /** The host said that's everyone. */
  lockedAt: at("locked_at"),
  endedAt: at("ended_at"),
  orderId: text("order_id").references(() => orders.id),
}, (t) => [index("groups_host").on(t.hostId)]);

/** A friend in a group order. They have no account, only a cookie. */
export const groupMembers = sqliteTable("group_members", {
  id: text("id").primaryKey().$defaultFn(randomUUID),
  groupId: text("group_id").notNull().references(() => groups.id, { onDelete: "cascade" }),
  tokenHash: text("token_hash").notNull().unique(),
  name: text("name").notNull(),
  diet: text("diet", { enum: ["veg", "jain", "eggetarian", "nonveg"] }).notNull(),
  allergens: list("allergens").notNull(),
  /** When they said they had finished choosing. */
  doneAt: at("done_at"),
  createdAt: at("created_at").notNull().$defaultFn(now),
}, (t) => [index("group_members_group").on(t.groupId)]);

export const groupItems = sqliteTable("group_items", {
  memberId: text("member_id").notNull().references(() => groupMembers.id, { onDelete: "cascade" }),
  dishId: text("dish_id").notNull().references(() => dishes.id),
  quantity: integer("quantity").notNull(),
}, (t) => [primaryKey({ columns: [t.memberId, t.dishId] })]);

export const chats = sqliteTable("chats", {
  id: text("id").primaryKey().$defaultFn(randomUUID),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** The preview waiting for this user's yes. Code sets and clears it, never the model. */
  pending: text("pending", { mode: "json" }).$type<PendingOrder>(),
  createdAt: at("created_at").notNull().$defaultFn(now),
}, (t) => [index("chats_user").on(t.userId, t.createdAt)]);

/** The model's own transcript. Rows are only ever added: Claude rejects edited history. */
export const chatMessages = sqliteTable("chat_messages", {
  chatId: text("chat_id").notNull().references(() => chats.id, { onDelete: "cascade" }),
  seq: integer("seq").notNull(),
  role: text("role", { enum: ["user", "assistant", "system"] }).notNull(),
  content: text("content", { mode: "json" }).$type<ChatContent>().notNull(),
  createdAt: at("created_at").notNull().$defaultFn(now),
}, (t) => [primaryKey({ columns: [t.chatId, t.seq] })]);

/** What the owner chose in the dev panel, over the values in .env. */
export const settings = sqliteTable("settings", {
  name: text("name").primaryKey(),
  value: text("value").notNull(),
});

/** How often something was asked for lately. The key is a hash, so no address or email is kept. */
export const rateLimits = sqliteTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetsAt: at("resets_at").notNull(),
});
