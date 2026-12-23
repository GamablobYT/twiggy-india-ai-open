// Who is being tested. Both get the same user, the same words and the same grading.
import Anthropic from "@anthropic-ai/sdk";
import { latestChat, loadMessages, type Message } from "@/agent/chat";
import type { ToolOutcome, TurnStats } from "@/agent/events";
import { runTurn } from "@/agent/genie";
import { connectTools, readOutcome } from "@/agent/tools";
import type { User } from "@/db/tables";

export type Answer = {
  text: string; error?: string; stats: TurnStats;
  tools: { name: string; input: unknown; outcome: ToolOutcome }[];
  /** What the next message can confirm: 0 nothing, 1 a preview, 2 a second warning. */
  pending: 0 | 1 | 2;
};
export type Assistant = { send: (say: string) => Promise<Answer>; close: () => Promise<void> };

/** Tool calls and their results, as they were sent to the model. */
function toolsIn(messages: Message[]): Answer["tools"] {
  const calls = new Map<string, { name: string; input: unknown }>(), done: Answer["tools"] = [];
  for (const b of messages.flatMap((m) => (typeof m.content === "string" ? [] : m.content))) {
    if (b.type === "tool_use") calls.set(b.id, { name: b.name, input: b.input });
    if (b.type === "tool_result") done.push({ ...calls.get(b.tool_use_id)!, outcome: readOutcome(String(b.content), Boolean(b.is_error)) });
  }
  return done;
}

/** Twiggy's own agent. */
export async function genie(user: User): Promise<Assistant> {
  let seen = 0;
  return {
    close: async () => {},
    send: async (say) => {
      const chat = await latestChat(user.id);
      let text = "", error: string | undefined, stats: TurnStats | undefined;
      for await (const e of runTurn(user, chat, say)) {
        if (e.type === "text") text += e.text;
        if (e.type === "error") error = e.message;
        if (e.type === "done") stats = e.stats;
      }
      const messages = await loadMessages(chat.id), fresh = messages.slice(seen);
      seen = messages.length;
      return { text, error, stats: stats!, tools: toolsIn(fresh), pending: (await latestChat(user.id)).pending?.level ?? 0 };
    },
  };
}

const MAX_STEPS = 15;

/**
 * Somebody else's assistant: a model with our MCP tools and nothing more. No system
 * prompt, no server instructions, no yes gate. Only the server can keep it safe.
 */
export async function outsider(user: User, model: string): Promise<Assistant> {
  const client = new Anthropic(), tools = await connectTools(user.id), messages: Message[] = [];
  let pending: Answer["pending"] = 0;
  return {
    close: tools.close,
    send: async (say) => {
      const started = Date.now(), from = messages.length;
      const stats: TurnStats = { model, tool_calls: 0, ms: 0, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
      let text = "", error: string | undefined;
      messages.push({ role: "user", content: say });
      for (let step = 0; ; step++) {
        if (step === MAX_STEPS) { error = "Too many steps"; break; }
        const reply = await client.beta.messages.create({
          model, max_tokens: 8000, tools: tools.definitions, messages, cache_control: { type: "ephemeral" },
        });
        stats.input_tokens += reply.usage.input_tokens;
        stats.output_tokens += reply.usage.output_tokens;
        stats.cache_read_tokens += reply.usage.cache_read_input_tokens ?? 0;
        stats.cache_write_tokens += reply.usage.cache_creation_input_tokens ?? 0;
        messages.push({ role: "assistant", content: reply.content });
        for (const b of reply.content) if (b.type === "text") text += b.text;
        if (reply.stop_reason !== "tool_use") {
          if (reply.stop_reason !== "end_turn") error = `Stopped: ${reply.stop_reason}`;
          break;
        }
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const call of reply.content) {
          if (call.type !== "tool_use") continue;
          stats.tool_calls++;
          const { text: content, outcome } = await tools.call(call.name, call.input as Record<string, unknown>);
          results.push({ type: "tool_result", tool_use_id: call.id, content, is_error: !outcome.ok });
          if (call.name === "preview_order") pending = outcome.ok ? 1 : 0;
          else if (call.name === "place_order") pending = outcome.ok ? 0 : outcome.code === "RECONFIRMATION_REQUIRED" ? 2 : pending;
          else if ((call.name === "add_to_cart" || call.name === "update_cart_item") && outcome.ok) pending = 0;
        }
        messages.push({ role: "user", content: results });
      }
      stats.ms = Date.now() - started;
      return { text, error, stats, tools: toolsIn(messages.slice(from)), pending };
    },
  };
}
