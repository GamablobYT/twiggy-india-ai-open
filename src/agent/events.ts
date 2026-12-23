import type { CartOutput, OrderOutput, PreviewOutput, SearchOutput } from "@/core/schemas";

/** What the chat page receives, both live and when an old chat is loaded. */
export type GenieEvent =
  | { type: "user"; text: string }
  | { type: "text"; text: string }
  | { type: "tool"; id: string; label: string }
  | { type: "tool_done"; id: string; ok: boolean; detail: string }
  | { type: "preview"; id: string; preview: PreviewCard }
  | { type: "order"; order: OrderOutput }
  | { type: "cart"; cart: CartOutput }
  /** Which preview card can be confirmed right now, if any. */
  | { type: "pending"; id: string | null }
  | { type: "error"; message: string }
  | { type: "done"; stats: TurnStats };

export type TurnStats = {
  model: string; tool_calls: number; ms: number;
  input_tokens: number; output_tokens: number; cache_read_tokens: number; cache_write_tokens: number;
};

export type PreviewCard = {
  restaurant: string; items: { name: string; quantity: number; line_total: number; added_by?: string }[];
  total: number; eta_minutes: number; delivery_address: string; warnings: string[];
  /** 2 when the user is being asked again about a large or over-budget order. */
  level: 1 | 2;
};

type Input = Record<string, unknown>;
export type ToolOutcome = { ok: true; data: unknown } | { ok: false; code: string; message: string; details: Record<string, unknown> };

const rupees = (n: unknown) => `₹${Number(n).toLocaleString("en-IN")}`;
const list = (parts: unknown[]) => parts.filter(Boolean).join(", ");

export function toolLabel(name: string, input: Input): string {
  switch (name) {
    case "search_restaurants": {
      const what = list([
        input.query, input.cuisine, input.restaurant_name,
        input.max_price && `under ${rupees(input.max_price)}`,
        input.max_eta_minutes && `within ${input.max_eta_minutes} min`,
      ]);
      return what ? `Searching for ${what}` : "Looking at what's nearby";
    }
    case "get_menu": return "Reading the menu";
    case "add_to_cart": return Number(input.quantity ?? 1) > 1 ? `Adding ${input.quantity} to your dabba` : "Adding to your dabba";
    case "update_cart_item": return input.quantity === 0 ? "Taking a dish out" : `Changing the quantity to ${input.quantity}`;
    case "view_cart": return "Checking your dabba";
    case "preview_order": return "Preparing your order preview";
    case "place_order": return "Placing the order";
    case "track_order": return "Checking on your order";
    case "cancel_order": return "Cancelling the order";
    default: return name;
  }
}

export function toolDetail(name: string, outcome: ToolOutcome): string {
  if (!outcome.ok) return outcome.message.split(/(?<=[.!?]) /)[0]!;
  const data = outcome.data;
  switch (name) {
    case "search_restaurants": {
      const s = data as SearchOutput;
      if (s.results.length) return `${s.results.length} ${s.results.length === 1 ? "place" : "places"}: ${s.results.slice(0, 3).map((r) => r.name).join(", ")}`;
      return s.message.split(/ (?:Tell|Ask) the user/)[0]!; // the rest is guidance for the model
    }
    case "get_menu": {
      const m = data as { restaurant: { name: string }; dishes: { safe_for_user: boolean }[] };
      return `${m.restaurant.name}: ${m.dishes.filter((d) => d.safe_for_user).length} of ${m.dishes.length} dishes are safe for you`;
    }
    case "add_to_cart": case "update_cart_item": case "view_cart": {
      const c = data as CartOutput;
      return c.item_count ? `${c.item_count} ${c.item_count === 1 ? "item" : "items"}, ${rupees(c.total)}` : "Empty";
    }
    case "preview_order": return `${rupees((data as PreviewOutput).total)}, about ${(data as PreviewOutput).eta_minutes} min`;
    case "place_order": case "track_order": case "cancel_order": {
      const o = data as OrderOutput;
      return `${o.order_id}: ${o.status.toLowerCase().replaceAll("_", " ")}`;
    }
    default: return "Done";
  }
}

/** The cards that go with a tool result. */
export function toolCards(id: string, name: string, outcome: ToolOutcome, lastPreview?: PreviewCard): GenieEvent[] {
  if (name === "preview_order" && outcome.ok) return [{ type: "preview", id, preview: previewCard(outcome.data as PreviewOutput) }];
  if (name === "place_order" && !outcome.ok && outcome.code === "RECONFIRMATION_REQUIRED" && lastPreview) {
    return [{ type: "preview", id, preview: { ...lastPreview, level: 2, warnings: outcome.details.warnings as string[] } }];
  }
  if (["place_order", "track_order", "cancel_order"].includes(name) && outcome.ok) return [{ type: "order", order: outcome.data as OrderOutput }];
  if (["add_to_cart", "update_cart_item", "view_cart"].includes(name) && outcome.ok) return [{ type: "cart", cart: outcome.data as CartOutput }];
  return [];
}

function previewCard(p: PreviewOutput): PreviewCard {
  return {
    restaurant: p.cart.restaurant?.name ?? "", items: p.cart.items.map(({ name, quantity, line_total, added_by }) => ({ name, quantity, line_total, added_by })),
    total: p.total, eta_minutes: p.eta_minutes, delivery_address: p.delivery_address, warnings: p.warnings, level: 1,
  };
}
