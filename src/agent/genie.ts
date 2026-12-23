import Anthropic from "@anthropic-ai/sdk";
import { CONFIRMATION_MINUTES, orderNews, secondYesWaitMs } from "@/core/orders";
import { momentFor } from "@/core/moment";
import { isUsual, pastDishes } from "@/core/usual";
import type { CartOutput, PreviewOutput } from "@/core/schemas";
import type { Chat, User } from "@/db/tables";
import type { PendingOrder } from "@/db/types";
import { isLive, loadMessages, saveStep, type Message } from "./chat";
import { isYes } from "./consent";
import { toolCards, toolDetail, toolLabel, type GenieEvent, type PreviewCard, type ToolOutcome, type TurnStats } from "./events";
import { systemPrompt, turnNote } from "./prompt";
import { connectTools, readOutcome } from "./tools";

const MODEL = process.env.GENIE_MODEL || "claude-opus-5-6";
const EFFORT = (process.env.GENIE_EFFORT || "medium") as "low" | "medium" | "high";
const MAX_STEPS = 12;

const NOT_CONFIRMED = JSON.stringify({
  error: {
    code: "NOT_CONFIRMED",
    message: "Not ordered. The user has not said a clear yes to the preview on screen. Make sure there is a current preview, then ask them and stop.",
  },
});

/** Runs one user message to the end of Genie's reply, reporting each step as it happens. */
export async function* runTurn(user: User, chat: Chat, text: string): AsyncGenerator<GenieEvent> {
  const started = Date.now();
  const stats: TurnStats = { model: MODEL, tool_calls: 0, ms: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
  const tools = await connectTools(user.id);
  try {
    const history = await loadMessages(chat.id), system = systemPrompt(user);
    const [{ outcome: cart }, moment, past, orders] = await Promise.all([tools.call("view_cart", {}), momentFor(user), pastDishes(user), orderNews(user)]);
    if (!cart.ok) throw new Error(cart.message);

    // The yes gate. `approved` is the only thing that lets place_order through.
    // A preview can be confirmed only by the very next message. After anything else
    // it is withdrawn, so a later "yes" to another question can't order it.
    let approved = isLive(chat.pending) && isYes(text) ? chat.pending : null;
    let pending = approved;
    let lastPreview = approved ? shownPreview(history) : undefined;
    if (chat.pending && !approved) {
      await saveStep(chat.id, history.length, [], null);
      yield { type: "pending", id: null };
    }

    let fresh: Message[] = [
      { role: "user", content: text },
      { role: "system", content: turnNote({ user, cart: cart.data as CartOutput, approved, withdrawn: chat.pending !== null && !approved, now: new Date(), moment, usual: past.find(isUsual), orders }) },
    ];
    let saved = history.length;
    const save = async () => {
      await saveStep(chat.id, saved, fresh, pending);
      history.push(...fresh);
      saved += fresh.length;
      fresh = [];
    };

    for (let step = 0; ; step++) {
      if (step === MAX_STEPS) {
        yield { type: "error", message: "That took too many steps, so I stopped. Nothing was ordered beyond what you see here. Try asking for one thing at a time." };
        break;
      }
      const stream = client().beta.messages.stream({
        model: MODEL,
        max_tokens: 16_000,
        system,
        tools: tools.definitions,
        messages: [...history, ...fresh],
        cache_control: { type: "ephemeral" },
        output_config: { effort: EFFORT },
        // A new release may change the prompt or tools. Old chats then lose
        // their earlier reasoning instead of failing.
        thinking: { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } },
        // If a safety filter wrongly stops a reply, another model answers it.
        fallbacks: "default",
        betas: ["server-side-fallback-2026-07-01", "thinking-binding-controls-2026-08-01"],
      });
      let spoke = false;
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          spoke = true;
          yield { type: "text", text: event.delta.text };
        }
      }
      const message = await stream.finalMessage();
      stats.input_tokens += message.usage.input_tokens;
      stats.output_tokens += message.usage.output_tokens;
      stats.cache_read_tokens += message.usage.cache_read_input_tokens ?? 0;
      stats.cache_write_tokens += message.usage.cache_creation_input_tokens ?? 0;

      const calls = message.content.filter((b) => b.type === "tool_use");
      if (message.stop_reason !== "tool_use") {
        // A reply that was cut off can hold half a tool call. Never run or keep it.
        if (message.stop_reason !== "end_turn" || calls.length) {
          yield { type: "error", message: "I couldn't finish that reply. Please try again." };
          break;
        }
        fresh.push({ role: "assistant", content: message.content });
        await save();
        if (!spoke) yield { type: "text", text: "Done." };
        break;
      }

      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      // One at a time and in order: "add this, then preview" depends on it.
      for (const call of calls) {
        const input = call.input as Record<string, unknown>;
        yield { type: "tool", id: call.id, label: toolLabel(call.name, input) };
        stats.tool_calls++;

        let result: { text: string; outcome: ToolOutcome };
        if (call.name === "place_order" && (!approved || input.confirmation_id !== approved.confirmation_id)) {
          result = { text: NOT_CONFIRMED, outcome: readOutcome(NOT_CONFIRMED, true) };
        } else {
          if (call.name === "place_order" && approved?.level === 2) {
            // This yes did come from the user, so a quick one waits here instead of being asked for again.
            const askedAt = Date.parse(approved.expires_at) - CONFIRMATION_MINUTES * 60_000;
            const early = askedAt + secondYesWaitMs() - Date.now();
            if (early > 0) await new Promise((r) => setTimeout(r, early + 50));
          }
          result = await tools.call(call.name, input);
        }
        const { outcome } = result;
        if (call.name === "place_order") approved = null; // one yes, one attempt
        pending = nextPending(call.id, call.name, outcome, pending);
        if (pending !== approved) approved = null;

        results.push({ type: "tool_result", tool_use_id: call.id, content: result.text, is_error: !outcome.ok });
        yield { type: "tool_done", id: call.id, ok: outcome.ok, detail: toolDetail(call.name, outcome) };
        for (const card of toolCards(call.id, call.name, outcome, lastPreview)) {
          if (card.type === "preview") lastPreview = card.preview;
          yield card;
        }
      }
      fresh.push({ role: "assistant", content: message.content }, { role: "user", content: results });
      await save();
      yield { type: "pending", id: pending?.tool_id ?? null };
    }
  } catch (e) {
    yield { type: "error", message: explainFailure(e) };
  } finally {
    await tools.close();
  }
  yield { type: "done", stats: { ...stats, ms: Date.now() - started } };
}

/** What the user may confirm after a tool call. Any change to the cart withdraws the preview. */
function nextPending(id: string, name: string, outcome: ToolOutcome, current: PendingOrder | null): PendingOrder | null {
  if (name === "preview_order") {
    if (!outcome.ok) return null;
    const p = outcome.data as PreviewOutput;
    return { confirmation_id: p.confirmation_id, tool_id: id, level: 1, total: p.total, expires_at: p.expires_at };
  }
  if (name === "place_order") {
    if (outcome.ok) return null;
    if (outcome.code === "NOT_CONFIRMED") return current;
    if (outcome.code !== "RECONFIRMATION_REQUIRED") return null;
    const d = outcome.details as { confirmation_id: string; expires_at: string; total: number };
    return { confirmation_id: d.confirmation_id, tool_id: id, level: 2, total: d.total, expires_at: d.expires_at };
  }
  return (name === "add_to_cart" || name === "update_cart_item") && outcome.ok ? null : current;
}

/** The latest preview in the transcript, needed to show it again for a second confirmation. */
function shownPreview(history: Message[]): PreviewCard | undefined {
  const names = new Map<string, string>();
  let last: PreviewCard | undefined;
  for (const { content } of history) {
    if (typeof content === "string") continue;
    for (const b of content) {
      if (b.type === "tool_use") names.set(b.id, b.name);
      if (b.type !== "tool_result") continue;
      const [card] = toolCards(b.tool_use_id, names.get(b.tool_use_id) ?? "", readOutcome(String(b.content), Boolean(b.is_error)), last);
      if (card?.type === "preview") last = card.preview;
    }
  }
  return last;
}

let cached: Anthropic | undefined;
const client = () => (cached ??= new Anthropic());

function explainFailure(e: unknown): string {
  console.error("Genie turn failed", e);
  if (e instanceof Anthropic.AuthenticationError || (e instanceof Anthropic.AnthropicError && !(e instanceof Anthropic.APIError))) {
    return "Genie has no working Claude API key. Add ANTHROPIC_API_KEY to .env and restart the server.";
  }
  if (e instanceof Anthropic.RateLimitError || (e instanceof Anthropic.APIError && e.status === 529)) {
    return "Genie is very busy right now. Wait a few seconds and send that again.";
  }
  return "Something went wrong on our side. Your cart is safe. Please send that again.";
}
