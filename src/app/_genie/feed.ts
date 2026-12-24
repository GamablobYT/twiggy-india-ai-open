import type { GenieEvent, MenuCard, PlaceCard, PreviewCard } from "@/agent/events";

export type Step = { id: string; label: string; state: "running" | "ok" | "refused"; detail?: string };
export type Part =
  | { kind: "text"; text: string }
  | { kind: "steps"; steps: Step[] }
  | { kind: "preview"; id: string; preview: PreviewCard }
  | { kind: "order"; orderId: string }
  | { kind: "menu"; menu: MenuCard }
  | { kind: "places"; places: PlaceCard[] }
  | { kind: "error"; message: string };
export type Turn = { from: "user"; text: string } | { from: "genie"; parts: Part[] };

/** Adds one event to the conversation on screen. Live and reloaded chats both go through here. */
export function addEvent(feed: Turn[], e: GenieEvent): Turn[] {
  if (e.type === "user") return [...feed, { from: "user", text: e.text }];
  const change = (edit: (parts: Part[]) => Part[]): Turn[] => {
    const last = feed.at(-1);
    return last?.from === "genie" ? [...feed.slice(0, -1), { from: "genie", parts: edit(last.parts) }] : [...feed, { from: "genie", parts: edit([]) }];
  };
  const push = (part: Part) => change((parts) => [...parts, part]);

  switch (e.type) {
    case "text":
      return change((parts) => {
        const last = parts.at(-1);
        return last?.kind === "text" ? [...parts.slice(0, -1), { kind: "text", text: last.text + e.text }] : [...parts, { kind: "text", text: e.text }];
      });
    case "tool":
      return change((parts) => {
        const step: Step = { id: e.id, label: e.label, state: "running" };
        const at = parts.findIndex((p) => p.kind === "steps");
        return at < 0 ? [...parts, { kind: "steps", steps: [step] }]
          : parts.map((p, i) => (i === at && p.kind === "steps" ? { ...p, steps: [...p.steps, step] } : p));
      });
    case "tool_done":
      return change((parts) => parts.map((p) => (p.kind !== "steps" ? p : {
        ...p, steps: p.steps.map((s) => (s.id === e.id ? { ...s, state: e.ok ? "ok" : "refused", detail: e.detail } : s)),
      })));
    case "preview": return push({ kind: "preview", id: e.id, preview: e.preview });
    case "menu": return change((parts) => [...parts.filter((p) => p.kind !== "menu" || p.menu.restaurant_id !== e.menu.restaurant_id), { kind: "menu", menu: e.menu }]);
    // Only the last search of a reply counts, and its places go below everything Genie says.
    case "places": return change((parts) => [...parts.filter((p) => p.kind !== "places"), ...(e.places.length ? [{ kind: "places" as const, places: e.places }] : [])]);
    case "order": return push({ kind: "order", orderId: e.order.order_id });
    case "error": return push({ kind: "error", message: e.message });
    default: return feed;
  }
}

/**
 * What there is to choose from below a reply. A menu that Genie only read on the way to
 * an order is left out, and so is the restaurant it chose.
 */
export function choices(parts: Part[]) {
  const chosen = parts.findLast((p) => p.kind === "preview")?.preview.restaurant;
  return {
    chosen: chosen !== undefined,
    menus: chosen !== undefined ? [] : parts.flatMap((p) => (p.kind === "menu" ? [p.menu] : [])),
    places: parts.flatMap((p) => (p.kind === "places" ? p.places.filter((x) => x.name !== chosen) : [])),
  };
}
