import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A stand-in for the Claude API with scripted replies, for tests and for looking
// at the page without a key. It is not a model and says nothing about how well
// Genie understands people: that is what the evals measure. To see the page with
// it, run `npm run dev:mock`.

type Block = { type: string; [k: string]: any };
type Msg = { role: string; content: string | Block[] };
export type Request = { system: { text: string; cache_control?: unknown }[]; tools: { name: string }[]; messages: Msg[]; [k: string]: any };
export type Reply = (string | { tool: string; input?: Record<string, unknown> })[] | { status: number } | { stop: string; blocks: string[] };
export type Brain = (req: Request) => Reply;

const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const prefix = (r: Request, upTo: number) => hash([r.system, r.tools, r.messages.slice(0, upTo)]);

/**
 * The rules the real API applies to a transcript. Returns what is wrong, if anything.
 * Genie asks the API to drop old reasoning when the prompt has changed. Strict mode
 * rejects that too, so the tests notice if Genie ever edits its own history.
 */
function problemWith(r: Request, strict: boolean): string | null {
  for (const [i, m] of r.messages.entries()) {
    const before = r.messages[i - 1], after = r.messages[i + 1];
    if (m.role === "system" && (before?.role !== "user" || (after && after.role !== "assistant"))) return `messages.${i}: system message in the wrong place`;
    if (m.role !== "assistant" || typeof m.content === "string") continue;
    for (const b of m.content) {
      if (b.type === "thinking" && (strict || r.thinking?.block_binding?.prefix_mismatch_behavior !== "drop_block") && b.signature !== prefix(r, i)) return `messages.${i}: the block is bound to a different conversation`;
    }
    const asked = m.content.filter((b) => b.type === "tool_use").map((b) => b.id);
    const answered = Array.isArray(after?.content) ? after.content.filter((b) => b.type === "tool_result").map((b) => b.tool_use_id) : [];
    if (asked.join() !== answered.join()) return `messages.${i}: tool_use without a matching tool_result`;
  }
  return null;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function answer(req: IncomingMessage, res: ServerResponse, brain: Brain, seen: Request[], delay: number, strict: boolean) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw) as Request;
  seen.push(body);
  const fail = (status: number, message: string) => {
    res.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" });
    res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } }));
  };
  const problem = problemWith(body, strict);
  if (problem) return fail(400, problem);
  const reply = brain(body);
  if ("status" in reply) return fail(reply.status, "scripted failure");

  const parts = Array.isArray(reply) ? reply : reply.blocks;
  const stop = Array.isArray(reply) ? (parts.some((p) => typeof p !== "string") ? "tool_use" : "end_turn") : reply.stop;
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream" });
  send("message_start", {
    message: {
      id: `msg_${randomUUID()}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    },
  });
  send("content_block_start", { index: 0, content_block: { type: "thinking", thinking: "", signature: "" } });
  send("content_block_delta", { index: 0, delta: { type: "signature_delta", signature: prefix(body, body.messages.length) } });
  send("content_block_stop", { index: 0 });
  for (const [i, part] of parts.entries()) {
    const index = i + 1;
    await wait(delay * 10);
    if (typeof part === "string") {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      for (const word of part.split(/(?<= )/)) {
        send("content_block_delta", { index, delta: { type: "text_delta", text: word } });
        await wait(delay);
      }
    } else {
      send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${randomUUID()}`, name: part.tool, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(part.input ?? {}) } });
    }
    send("content_block_stop", { index });
  }
  send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } });
  send("message_stop", {});
  res.end();
}

export async function startMockClaude(brain: Brain, { port = 0, delay = 0, strict = true } = {}) {
  const mock = { brain, strict, seen: [] as Request[], url: "", close: () => {} };
  const server = createServer((req, res) => {
    answer(req, res, mock.brain, mock.seen, delay, mock.strict).catch((e) => { console.error(e); res.destroy(); });
  });
  await new Promise<void>((ready) => server.listen(port, "127.0.0.1", ready));
  mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mock.close = () => { server.closeAllConnections(); server.close(); };
  return mock;
}

/** The user's latest words, the app's note, and the tool results since then. */
export function thisTurn(r: Request) {
  const at = r.messages.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const results = r.messages.slice(at).flatMap((m) => (m.role === "user" && Array.isArray(m.content) ? m.content : []))
    .map((b) => ({ ok: !b.is_error, data: JSON.parse(b.content) }));
  return { text: String(r.messages[at]!.content), note: String(r.messages[at + 1]?.content ?? ""), results };
}

/** Enough of a routine to walk through every state of the page. */
export const demoBrain: Brain = (r) => {
  const { text, note, results } = thisTurn(r);
  const last = results.at(-1);
  const say = text.toLowerCase();
  const cart = JSON.parse(/^Cart: (\{.*)$/m.exec(note)?.[1] ?? "null") as { items: { dish_id: string; name: string }[] } | null;
  const approvedId = /confirmation_id (\S+)\.$/m.exec(note)?.[1];

  if (approvedId) {
    if (!last) return [{ tool: "place_order", input: { confirmation_id: approvedId } }];
    if (last.ok) return ["Done, your order is in. The kitchen should accept it in a few seconds."];
    return [`${last.data.error.message.split(". Ask")[0]}. Should I go ahead anyway?`];
  }
  if (/nice|hungry/.test(say)) return ["Happy to help. Are you after something spicy and filling, or something light?"];
  const menu = /menu (?:of|from|at) (.+)/.exec(text)?.[1];
  if (menu) return !last ? [{ tool: "get_menu", input: { restaurant_id: menu } }] : [last.ok ? "Here is what they have. The well rated ones are on top." : last.data.error.message];
  if (/places/.test(say)) return last ? ["These get to you quickly. Tap one to see its menu."] : [{ tool: "search_restaurants", input: { query: say.replace(/.*places (for|with) /, "") } }];
  if (/where|track/.test(say)) return last ? [last.ok ? "Here is the latest on your order." : "You have no orders yet."] : [{ tool: "track_order" }];
  const change = /make it (two|three|\d+)/.exec(say);
  if (change && !cart) return ["Make two of what? Tell me a dish and I'll take it from there."];
  if (change) {
    const quantity = { two: 2, three: 3 }[change[1]!] ?? Number(change[1]);
    if (!last) return [{ tool: "update_cart_item", input: { dish_id: cart!.items[0]!.dish_id, quantity } }];
    if (results.length === 1) return [{ tool: "preview_order" }];
    return [`Now ${quantity} of the **${cart!.items[0]!.name}**. Shall I place it?`];
  }
  if (/preview/.test(say) && cart) return last ? ["Here is everything in your dabba. Shall I place it?"] : [{ tool: "preview_order" }];
  if (!last) return [{ tool: "search_restaurants", input: { query: text.slice(0, 180) } }];
  if (!last.ok) return [last.data.error.message];
  if (last.data.results?.length) return [{ tool: "add_to_cart", input: { dish_id: last.data.results[0].matching_dishes[0].dish_id, replace_cart: true } }];
  if (last.data.results) {
    const other = last.data.alternatives[0];
    return [`${last.data.message.split(". Tell")[0]}. ${other ? `How about the **${other.name}** from ${other.restaurant_name} for ₹${other.price}?` : ""}`];
  }
  if (last.data.confirmation_id) return [`The **${last.data.cart.items[0].name}** is the best rated match that gets to you quickly. Shall I place it?`];
  return [{ tool: "preview_order" }];
};
