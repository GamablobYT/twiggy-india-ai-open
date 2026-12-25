import { desc, eq } from "drizzle-orm";
import type Anthropic from "@anthropic-ai/sdk";
import { getDb } from "@/db";
import { chatMessages, chats, type Chat } from "@/db/tables";
import type { ChatContent, PendingOrder } from "@/db/types";
import { toolCards, toolDetail, toolLabel, type GenieEvent, type PreviewCard } from "./events";
import { readOutcome } from "./tools";

export type Message = Anthropic.Beta.BetaMessageParam & { content: ChatContent };

export async function latestChat(userId: string): Promise<Chat> {
  const db = await getDb();
  const [chat] = await db.select().from(chats).where(eq(chats.userId, userId)).orderBy(desc(chats.createdAt)).limit(1);
  return chat ?? newChat(userId);
}

export async function newChat(userId: string): Promise<Chat> {
  const [chat] = await (await getDb()).insert(chats).values({ userId }).returning();
  return chat!;
}

export async function loadMessages(chatId: string): Promise<Message[]> {
  const rows = await (await getDb()).select().from(chatMessages).where(eq(chatMessages.chatId, chatId)).orderBy(chatMessages.seq);
  return rows.map((r) => ({ role: r.role, content: r.content }) as Message);
}

/** Adds to the transcript and records what the user can confirm, together or not at all. */
export async function saveStep(chatId: string, from: number, messages: Message[], pending: PendingOrder | null) {
  await (await getDb()).transaction(async (tx) => {
    if (messages.length) {
      await tx.insert(chatMessages).values(messages.map((m, i) => ({ chatId, seq: from + i, role: m.role, content: m.content })));
    }
    await tx.update(chats).set({ pending }).where(eq(chats.id, chatId));
  });
}

/** Turns a stored transcript back into the events the page saw live. */
export function replay(messages: Message[], pending: PendingOrder | null): GenieEvent[] {
  const events: GenieEvent[] = [];
  const names = new Map<string, string>();
  let lastPreview: PreviewCard | undefined;
  for (const { role, content } of messages) {
    if (role === "system") continue;
    if (typeof content === "string") {
      events.push({ type: role === "user" ? "user" : "text", text: content });
      continue;
    }
    for (const block of content) {
      if (block.type === "text") events.push({ type: "text", text: block.text });
      if (block.type === "tool_use") {
        names.set(block.id, block.name);
        events.push({ type: "tool", id: block.id, label: toolLabel(block.name, block.input as Record<string, unknown>) });
      }
      if (block.type === "tool_result") {
        const name = names.get(block.tool_use_id) ?? "";
        const outcome = readOutcome(String(block.content), Boolean(block.is_error));
        events.push({ type: "tool_done", id: block.tool_use_id, ok: outcome.ok, detail: toolDetail(name, outcome) });
        for (const card of toolCards(block.tool_use_id, name, outcome, lastPreview)) {
          if (card.type === "preview") lastPreview = card.preview;
          events.push(card);
        }
      }
    }
  }
  events.push({ type: "pending", id: isLive(pending) ? pending.tool_id : null });
  return events;
}

export type StepDetails = { id: string; name: string; input: unknown; ok: boolean; result: unknown };

/** The exact call and response behind each of these steps. */
export function stepDetails(messages: Message[], ids: string[]): StepDetails[] {
  const blocks = messages.flatMap((m) => (typeof m.content === "string" ? [] : m.content));
  return blocks.flatMap((b) => {
    if (b.type !== "tool_use" || !ids.includes(b.id)) return [];
    const got = blocks.find((r) => r.type === "tool_result" && r.tool_use_id === b.id);
    if (got?.type !== "tool_result") return [];
    const text = String(got.content);
    let result: unknown = text;
    try { result = JSON.parse(text); } catch { /* shown as it is */ }
    return [{ id: b.id, name: b.name, input: b.input, ok: !got.is_error, result }];
  });
}

export const isLive = (p: PendingOrder | null): p is PendingOrder => p !== null && new Date(p.expires_at) > new Date();
