import { profileView } from "@/core/accounts";
import { viewCart } from "@/core/cart";
import { ideasFor } from "@/core/catalogue";
import { canConfirm, listOrders } from "@/core/orders";
import type { User } from "@/db/tables";
import { latestChat, loadMessages, replay } from "./chat";

/** Everything the chat page needs to draw itself. */
export async function pageState(user: User) {
  const chat = await latestChat(user.id);
  // The cart can change outside the chat, and then the preview in it no longer counts.
  const pending = chat.pending && (await canConfirm(user, chat.pending.confirmation_id)) ? chat.pending : null;
  const [messages, cart, orders, ideas] = await Promise.all([loadMessages(chat.id), viewCart(user), listOrders(user), ideasFor(user)]);
  return { profile: profileView(user), events: replay(messages, pending), cart, orders, ideas };
}
export type PageState = Awaited<ReturnType<typeof pageState>>;
