import { onPostgres } from "./dialect";
import * as pg from "./schema.pg";
import * as sqlite from "./schema.sqlite";

// Postgres when deployed, SQLite on a developer's machine. The rest of the code
// is written once, against the Postgres types, and uses only what both support.

type Rows<S> = { [K in keyof S]: S[K] extends { $inferSelect: infer R } ? R : never };
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameColumns: Same<Rows<typeof pg>, Rows<typeof sqlite>> = true;
void sameColumns;

const tables = (onPostgres ? pg : sqlite) as typeof pg;
export const {
  users, credentials, restaurants, dishes, carts, cartItems, confirmations, orders, groups, groupMembers, groupItems, chats, chatMessages, settings, rateLimits,
} = tables;

export type User = typeof pg.users.$inferSelect;
export type Restaurant = typeof pg.restaurants.$inferSelect;
export type Dish = typeof pg.dishes.$inferSelect;
export type Order = typeof pg.orders.$inferSelect;
export type Group = typeof pg.groups.$inferSelect;
export type Chat = typeof pg.chats.$inferSelect;
