import { and, asc, eq, isNull } from "drizzle-orm";
import type { z } from "zod";
import { getDb, type Db } from "@/db";
import { dishes, groupItems, groupMembers, groups, orders, restaurants, users, type Group, type User } from "@/db/tables";
import { assertCanOrderFrom, canStillAdd, loadCart, lockCart } from "./cart";
import { getMenu } from "./catalogue";
import { AppError } from "./errors";
import { orderView } from "./orders";
import { assertSafe, limitsFor, normalizeAllergens } from "./safety";
import type { friendDishInput, joinInput } from "./schemas";
import { newGroupId, newSecret, sha256 } from "./secrets";

// Group orders. The host shares a link, and friends add their own dishes from the
// same restaurant without an account. loadCart puts those dishes into the host's
// cart, so the preview, the confirmation and the order cover them like any other.
// Only the host can place the order, and every change takes the lock on their cart.

const MAX_FRIENDS = 12, MAX_DISHES = 10;

const running = (hostId: string) => and(eq(groups.hostId, hostId), isNull(groups.orderId), isNull(groups.endedAt));
const statusOf = (g: Group) => {
  if (g.orderId) return "ordered" as const;
  if (g.endedAt) return "ended" as const;
  return canStillAdd(g) ? "open" as const : "locked" as const;
};
const CLOSED = { ordered: "This order has already been placed.", ended: "The host ended this group order.", locked: "The host has closed this order to new dishes." };

function assertOpen(group: Group) {
  const status = statusOf(group);
  if (status !== "open") throw new AppError("GROUP_CLOSED", CLOSED[status]);
}

// ---- the host ----

/** What each friend has added, for the host's page. */
export async function hostGroup(user: User) {
  const db = await getDb();
  const [group] = await db.select().from(groups).where(running(user.id));
  return group ? { code: group.id, open: statusOf(group) === "open", people: await peopleIn(db, group.id) } : null;
}
export type HostGroup = NonNullable<Awaited<ReturnType<typeof hostGroup>>>;

async function peopleIn(tx: Db, groupId: string) {
  const members = await tx.select().from(groupMembers).where(eq(groupMembers.groupId, groupId)).orderBy(asc(groupMembers.createdAt));
  const items = await tx.select({ memberId: groupItems.memberId, quantity: groupItems.quantity, dish: dishes }).from(groupItems)
    .innerJoin(groupMembers, eq(groupItems.memberId, groupMembers.id)).innerJoin(dishes, eq(groupItems.dishId, dishes.id))
    .where(eq(groupMembers.groupId, groupId)).orderBy(dishes.id);
  return members.map((m) => {
    const mine = items.filter((i) => i.memberId === m.id);
    return {
      id: m.id, name: m.name, done: m.doneAt !== null, total: mine.reduce((n, i) => n + i.quantity * i.dish.price, 0),
      items: mine.map((i) => ({ dish_id: i.dish.id, name: i.dish.name, quantity: i.quantity, line_total: i.quantity * i.dish.price })),
    };
  });
}

export async function startGroup(user: User) {
  await (await getDb()).transaction(async (tx) => {
    await lockCart(tx, user.id);
    const { group, restaurant, lines } = await loadCart(tx, user.id);
    if (group) return;
    if (!restaurant || !lines.length) throw new AppError("CART_EMPTY", "Put a dish in your dabba first. Everyone orders from the same restaurant.");
    assertCanOrderFrom(restaurant, user);
    await tx.insert(groups).values({ id: newGroupId(), hostId: user.id, restaurantId: restaurant.id });
  });
  return hostGroup(user);
}

/** Stops friends from changing anything, or lets them back in for another few hours. */
export async function openGroup(user: User, open: boolean) {
  await (await getDb()).transaction(async (tx) => {
    await lockCart(tx, user.id);
    await tx.update(groups).set(open ? { lockedAt: null, createdAt: new Date() } : { lockedAt: new Date() }).where(running(user.id));
  });
  return hostGroup(user);
}

/** Friends' dishes leave the cart with the group. */
export async function endGroup(user: User) {
  await (await getDb()).transaction(async (tx) => {
    await lockCart(tx, user.id);
    await tx.update(groups).set({ endedAt: new Date() }).where(running(user.id));
  });
  return null;
}

/** The host pays, so they may take any friend's dish out. */
export async function removeFriendDish(user: User, input: { member_id: string; dish_id: string }) {
  await (await getDb()).transaction(async (tx) => {
    await lockCart(tx, user.id);
    const [group] = await tx.select().from(groups).where(running(user.id));
    const member = group && (await tx.select().from(groupMembers).where(eq(groupMembers.groupId, group.id))).find((m) => m.id === input.member_id);
    if (!member) throw new AppError("NOT_FOUND", "That person is not in your group order.");
    await tx.delete(groupItems).where(and(eq(groupItems.memberId, member.id), eq(groupItems.dishId, input.dish_id)));
  });
  return hostGroup(user);
}

// ---- the friends ----

async function findGroup(tx: Db, code: string) {
  const [row] = await tx.select().from(groups).innerJoin(users, eq(groups.hostId, users.id))
    .innerJoin(restaurants, eq(groups.restaurantId, restaurants.id)).where(eq(groups.id, code.trim().toUpperCase()));
  if (!row) throw new AppError("NOT_FOUND", "This link doesn't lead to a group order. Ask your friend to send it again.");
  return { group: row.groups, host: row.users, restaurant: row.restaurants };
}

async function findMember(tx: Db, groupId: string, token: string | undefined) {
  const [member] = token ? await tx.select().from(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.tokenHash, sha256(token)))) : [];
  return member;
}

/** What anyone with the link sees. Never the host's address, or what anybody else can't eat. */
export async function groupView(code: string, token?: string) {
  const db = await getDb();
  const { group, host, restaurant } = await findGroup(db, code);
  const me = await findMember(db, group.id, token);
  const [order] = group.orderId ? await db.select().from(orders).where(eq(orders.id, group.orderId)) : [];
  return {
    code: group.id, host: host.name === "Guest" ? null : host.name.split(" ")[0]!, city: host.city, status: statusOf(group),
    restaurant: { name: restaurant.name, cuisine: restaurant.cuisine, rating: restaurant.rating },
    me: me ? { id: me.id, name: me.name, diet: me.diet, allergens: me.allergens } : null,
    people: await peopleIn(db, group.id),
    order: order ? { status: orderView(order, restaurant.name).status, eta_minutes: order.etaMinutes } : null,
  };
}
export type GroupView = Awaited<ReturnType<typeof groupView>>;

export async function joinGroup(code: string, input: z.output<typeof joinInput>) {
  const token = newSecret("frd");
  await (await getDb()).transaction(async (tx) => {
    const { group } = await findGroup(tx, code);
    await lockCart(tx, group.hostId);
    assertOpen((await findGroup(tx, code)).group); // it may have closed while we waited
    const members = await tx.select().from(groupMembers).where(eq(groupMembers.groupId, group.id));
    if (members.length >= MAX_FRIENDS) throw new AppError("GROUP_CLOSED", `This order already has ${MAX_FRIENDS} friends in it.`);
    if (members.some((m) => m.name.toLowerCase() === input.name.toLowerCase())) {
      throw new AppError("INVALID_INPUT", `There's already a ${input.name} in this order. Add an initial.`);
    }
    await tx.insert(groupMembers).values({
      groupId: group.id, tokenHash: sha256(token), name: input.name, diet: input.diet, allergens: normalizeAllergens(input.allergens),
    });
  });
  return token;
}

const NOT_JOINED = () => new AppError("UNAUTHORIZED", "Join the order first.");

/** The restaurant's menu, with each dish checked against this friend's limits. */
export async function groupMenu(code: string, token?: string) {
  const db = await getDb();
  const { group, host } = await findGroup(db, code);
  const me = await findMember(db, group.id, token);
  if (!me) throw NOT_JOINED();
  return (await getMenu({ ...host, diet: me.diet, allergens: me.allergens, budget: null }, { restaurant_id: group.restaurantId })).dishes;
}

export async function setFriendDish(code: string, token: string | undefined, input: z.output<typeof friendDishInput>) {
  await (await getDb()).transaction(async (tx) => {
    const { group } = await findGroup(tx, code);
    await lockCart(tx, group.hostId);
    assertOpen((await findGroup(tx, code)).group);
    const me = await findMember(tx, group.id, token);
    if (!me) throw NOT_JOINED();
    if (me.doneAt) throw new AppError("GROUP_CLOSED", "You said you're done. Tap \"Change my dishes\" first.");
    const dishId = input.dish_id.toUpperCase(), line = and(eq(groupItems.memberId, me.id), eq(groupItems.dishId, dishId));
    if (input.quantity === 0) return void (await tx.delete(groupItems).where(line));

    const [dish] = await tx.select().from(dishes).where(and(eq(dishes.id, dishId), eq(dishes.restaurantId, group.restaurantId)));
    if (!dish) throw new AppError("NOT_FOUND", "That dish isn't on this restaurant's menu.");
    assertSafe(dish, limitsFor(me));
    const others = (await tx.select().from(groupItems).where(eq(groupItems.memberId, me.id))).filter((i) => i.dishId !== dishId);
    if (others.length >= MAX_DISHES) throw new AppError("INVALID_INPUT", `Pick up to ${MAX_DISHES} different dishes.`);
    await tx.insert(groupItems).values({ memberId: me.id, dishId, quantity: input.quantity })
      .onConflictDoUpdate({ target: [groupItems.memberId, groupItems.dishId], set: { quantity: input.quantity } });
  });
  return groupView(code, token);
}

/** A friend has finished choosing, or wants to change something after all. The order itself stays open for the others. */
export async function setFriendDone(code: string, token: string | undefined, done: boolean) {
  await (await getDb()).transaction(async (tx) => {
    const { group } = await findGroup(tx, code);
    await lockCart(tx, group.hostId);
    assertOpen((await findGroup(tx, code)).group);
    const me = await findMember(tx, group.id, token);
    if (!me) throw NOT_JOINED();
    await tx.update(groupMembers).set({ doneAt: done ? new Date() : null }).where(eq(groupMembers.id, me.id));
  });
  return groupView(code, token);
}
