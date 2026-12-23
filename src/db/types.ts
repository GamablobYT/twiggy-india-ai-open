import type Anthropic from "@anthropic-ai/sdk";

export type OrderLine = {
  dish_id: string; name: string; quantity: number; unit_price: number;
  veg_type?: "veg" | "egg" | "nonveg"; jain_friendly?: boolean; allergens?: string[];
  /** The friend who added it, in a group order. */
  added_by?: string;
};

/** Exactly what is sent to the model, content blocks included. */
export type ChatContent = NonNullable<Anthropic.Beta.BetaMessageParam["content"]>;

export type PendingOrder = {
  confirmation_id: string;
  /** The tool call whose card is on screen. */
  tool_id: string;
  /** 2 means the user is being asked again about a large or over-budget order. */
  level: 1 | 2;
  total: number;
  expires_at: string;
};
