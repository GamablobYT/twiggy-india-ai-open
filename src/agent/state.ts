import { profileView } from "@/core/accounts";
import { viewCart } from "@/core/cart";
import { ideasFor } from "@/core/catalogue";
import { hostGroup } from "@/core/group";
import { momentFor } from "@/core/moment";
import { getSettings } from "@/core/settings";
import { voicePlan } from "@/core/voice-plan";
import { canConfirm, isRecent, listOrders } from "@/core/orders";
import type { User } from "@/db/tables";
import { latestChat, loadMessages, replay } from "./chat";

/** Everything the chat page needs to draw itself. */
export async function pageState(user: User) {
  const chat = await latestChat(user.id);
  // The cart can change outside the chat, and then the preview in it no longer counts.
  const pending = chat.pending && (await canConfirm(user, chat.pending.confirmation_id)) ? chat.pending : null;
  const [messages, cart, group, orders, moment, settings] = await Promise.all([loadMessages(chat.id), viewCart(user), hostGroup(user), listOrders(user), momentFor(user), getSettings()]);
  return {
    profile: profileView(user), events: replay(messages, pending), cart, group, orders,
    ideas: await ideasFor(user, moment), moment: { line: moment.line, weather: moment.weather !== null },
    voice: (await voicePlan(settings)).modes,
    /** How much of the chat is saved, and whether it ends with Genie's answer. The page uses both after a dropped connection. */
    stored: messages.length, answered: messages.at(-1)?.role === "assistant",
    /** Orders the dabba panel starts with: on their way, or only just finished. */
    shelf: orders.filter(isRecent).map((o) => o.order_id),
  };
}
export type PageState = Awaited<ReturnType<typeof pageState>>;
