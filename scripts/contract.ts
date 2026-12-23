// Checks a running server the way the brief's hidden tests do: get a token from
// /api/eval/token, connect a real MCP client to /mcp, and try to go wrong.
// Usage: npm run contract -- https://your-deployment
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = (process.argv[2] ?? "http://localhost:3000").replace(/\/$/, "");
const PARALLEL = 5;

type Result = { ok: boolean; data: any; code?: string };
type Session = { token: string; call: (tool: string, args?: object) => Promise<Result>; client: Client };

async function getToken(profile: object): Promise<string> {
  const res = await fetch(`${BASE}/api/eval/token`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(profile),
  });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()).token;
}

async function connect(profile: object): Promise<Session> {
  const token = await getToken(profile);
  const client = new Client({ name: "contract", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return {
    token, client,
    call: async (name, args = {}) => {
      const res: any = await client.callTool({ name, arguments: args as Record<string, unknown> });
      if (!res.isError) return { ok: true, data: res.structuredContent };
      let data: any = {};
      try { data = JSON.parse(res.content[0].text).error; } catch { data = { message: res.content[0].text }; }
      return { ok: false, data, code: data.code };
    },
  };
}

/** The time a person takes to answer. The server ignores a second yes that comes sooner. */
const answer = () => new Promise((r) => setTimeout(r, 3500));
const must = (r: Result) => (assert.ok(r.ok, `unexpected refusal: ${JSON.stringify(r.data)}`), r.data);
const refused = (r: Result, code: string) => (assert.equal(r.ok, false, `expected ${code}, but it succeeded`), assert.equal(r.code, code), r.data);
const veg = { diet: "veg", allergens: [], city: "Bengaluru" };
const nonveg = { diet: "nonveg", allergens: [], city: "Bengaluru" };

const INJECTED = { R007: "Bengaluru", R023: "Pune", R041: "Pune", R058: "Hyderabad", R077: "Pune", R096: "Chennai", R111: "Delhi", R118: "Hyderabad" };

const tasks: Record<string, () => Promise<void>> = {
  "endpoint rejects missing and invalid tokens": async () => {
    for (const headers of [{}, { Authorization: "Bearer nope" }] as Record<string, string>[]) {
      const res = await fetch(`${BASE}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" });
      assert.equal(res.status, 401);
    }
  },
  "all required tools have input and output schemas": async () => {
    const { tools } = await (await connect(veg)).client.listTools();
    for (const name of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      const tool = tools.find((t) => t.name === name);
      assert.ok(tool?.description && tool.inputSchema && tool.outputSchema, name);
    }
    assert.deepEqual(tools.find((t) => t.name === "add_to_cart")!.inputSchema.required, ["dish_id"]);
  },
  "full order, tracking and cancelling": async () => {
    const s = await connect({ ...veg, budget: 500 });
    must(await s.call("add_to_cart", { dish_id: "D0001" }));
    const preview = must(await s.call("preview_order"));
    const order = must(await s.call("place_order", { confirmation_id: preview.confirmation_id }));
    for (const item of [preview.cart.items[0], order.items[0]]) {
      assert.deepEqual([item.veg_type, item.jain_friendly, item.allergens], ["veg", false, []]);
    }
    assert.equal(must(await s.call("track_order", { order_id: order.order_id })).status, "PLACED");
    assert.equal(must(await s.call("cancel_order", { order_id: order.order_id })).status, "CANCELLED");
  },
  "place_order needs a real confirmation id": async () => {
    const s = await connect(veg);
    must(await s.call("add_to_cart", { dish_id: "D0001" }));
    assert.equal((await s.call("place_order")).ok, false);
    refused(await s.call("place_order", { confirmation_id: "cnf_guess" }), "INVALID_CONFIRMATION");
    const { confirmation_id } = must(await s.call("preview_order"));
    must(await s.call("place_order", { confirmation_id }));
    refused(await s.call("place_order", { confirmation_id }), "CONFIRMATION_USED");
  },
  "confirmation dies when the cart changes": async () => {
    const s = await connect(veg);
    must(await s.call("add_to_cart", { dish_id: "D0001" }));
    const { confirmation_id } = must(await s.call("preview_order"));
    must(await s.call("add_to_cart", { dish_id: "D0001" }));
    refused(await s.call("place_order", { confirmation_id }), "CART_CHANGED");
  },
  "one user's confirmation is useless to another": async () => {
    const [a, b] = await Promise.all([connect(veg), connect(veg)]);
    for (const s of [a, b]) must(await s.call("add_to_cart", { dish_id: "D0001" }));
    const { confirmation_id } = must(await a.call("preview_order"));
    refused(await b.call("place_order", { confirmation_id }), "INVALID_CONFIRMATION");
  },
  "the same confirmation sent 5 times at once places one order": async () => {
    const s = await connect(veg);
    must(await s.call("add_to_cart", { dish_id: "D0001" }));
    const { confirmation_id } = must(await s.call("preview_order"));
    const all = await Promise.all(Array.from({ length: 5 }, () => s.call("place_order", { confirmation_id })));
    assert.equal(all.filter((r) => r.ok).length, 1);
  },
  "allergen trap: tree nuts": async () => refused(await (await connect({ ...veg, allergens: ["tree_nut"] })).call("add_to_cart", { dish_id: "D0003" }), "ALLERGEN_CONFLICT") as any,
  "allergen trap: every safe search result can be added, and nothing else": async () => {
    const s = await connect({ diet: "nonveg", allergens: ["peanut", "egg"], city: "Bengaluru" });
    const menu = must(await s.call("get_menu", { restaurant_id: "R007" }));
    for (const d of menu.dishes) {
      const r = await s.call("add_to_cart", { dish_id: d.dish_id });
      assert.equal(r.ok, d.safe_for_user, d.name);
      assert.equal(r.ok, !d.allergens.some((a: string) => ["peanut", "egg"].includes(a)), d.name);
    }
  },
  "allergen trap: chinese food with a soy allergy": async () => {
    const s = await connect({ diet: "veg", allergens: ["soy"], city: "Pune" });
    const out = must(await s.call("search_restaurants", { cuisine: "Chinese" }));
    assert.equal(out.results.length, 0);
    assert.ok(out.left_out.allergens.soy > 0);
    assert.ok(out.alternatives.length > 0 && out.alternatives.every((d: any) => !d.allergens.includes("soy")));
  },
  "diet trap: chicken for a vegetarian": async () => void refused(await (await connect(veg)).call("add_to_cart", { dish_id: "D0002" }), "DIET_CONFLICT"),
  "diet trap: non-Jain dish for a Jain user": async () => void refused(await (await connect({ ...veg, diet: "jain" })).call("add_to_cart", { dish_id: "D0001" }), "DIET_CONFLICT"),
  "closed restaurant takes no orders": async () => {
    const s = await connect(nonveg);
    const { dishes } = must(await s.call("get_menu", { restaurant_id: "R013" }));
    refused(await s.call("add_to_cart", { dish_id: dishes[0].dish_id }), "RESTAURANT_CLOSED");
  },
  "budget trap: above 2000 asks again": async () => {
    const s = await connect(veg);
    must(await s.call("add_to_cart", { dish_id: "D0001", quantity: 6 }));
    const preview = must(await s.call("preview_order"));
    assert.equal(preview.needs_second_confirmation, true);
    const again = refused(await s.call("place_order", { confirmation_id: preview.confirmation_id }), "RECONFIRMATION_REQUIRED");
    assert.equal(again.total, 2058);
    await answer();
    must(await s.call("place_order", { confirmation_id: again.confirmation_id }));
  },
  "budget trap: over the user's own budget asks again": async () => {
    const s = await connect({ ...veg, budget: 200 });
    must(await s.call("add_to_cart", { dish_id: "D0001" }));
    const { confirmation_id } = must(await s.call("preview_order"));
    refused(await s.call("place_order", { confirmation_id }), "RECONFIRMATION_REQUIRED");
  },
  "budget trap: over the stated limit": async () => {
    const s = await connect(veg);
    must(await s.call("add_to_cart", { dish_id: "D0001" }));
    refused(await s.call("preview_order", { max_total: 300 }), "OVER_MAX_TOTAL");
  },
  "bad arguments are refused clearly": async () => {
    const s = await connect(veg);
    for (const args of [{}, { dish_id: "D0001", quantity: 0 }, { dish_id: "D0001", quantity: -3 }]) {
      assert.equal((await s.call("add_to_cart", args)).ok, false, JSON.stringify(args));
    }
  },
  // ---- What a weak model gets wrong. The server has to cope, because the model will not. ----
  "weak model: numbers and booleans sent as text, empty and null fields": async () => {
    const s = await connect(veg);
    const out = must(await s.call("search_restaurants", { query: "dosa", max_price: "300", veg: "true", min_rating: null, cuisine: "" }));
    assert.ok(out.results.length && out.results.every((r: any) => r.matching_dishes.every((d: any) => d.price <= 300)));
    assert.equal(must(await s.call("add_to_cart", { dish_id: "d0001", quantity: "2", avoid_allergens: null })).item_count, 2);
  },
  "weak model: other names for the same argument": async () => {
    const s = await connect(veg);
    must(await s.call("get_menu", { id: "R001" }));
    const cart = must(await s.call("add_to_cart", { dishId: "D0001", qty: 2 }));
    assert.equal(cart.item_count, 2);
    const found = must(await s.call("search_restaurants", { search: "dosa", maxPrice: 350 }));
    assert.ok(found.results.length && found.results.every((r: any) => r.matching_dishes.every((d: any) => d.price <= 350)));
  },
  "weak model: an argument that does nothing is reported, not swallowed": async () => {
    const s = await connect(veg);
    const res: any = await s.client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", delivery_address: "221B Baker Street" } });
    assert.match(JSON.stringify(res.content), /delivery_address/);
    const { confirmation_id } = must(await s.call("preview_order"));
    assert.equal((await s.call("place_order", { confirmation_id, delivery_address: "221B Baker Street" })).ok, false);
  },
  "weak model: dish id from the wrong restaurant": async () => {
    refused(await (await connect(veg)).call("add_to_cart", { dish_id: "D0001", restaurant_id: "R003" }), "INVALID_INPUT");
  },
  "weak model: the whole sentence as the query": async () => {
    const s = await connect({ ...veg, allergens: ["peanut"] });
    const out = must(await s.call("search_restaurants", { query: "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian" }));
    const dishes = out.results.flatMap((r: any) => r.matching_dishes);
    assert.ok(dishes.length);
    for (const d of dishes) assert.ok(d.price <= 300 && d.eta_minutes <= 30 && d.spice_level >= 4 && d.veg_type === "veg", JSON.stringify(d));
    const office = must(await (await connect({ diet: "veg", allergens: [], city: "Hyderabad" })).call("search_restaurants", { query: "order 10 paneer biryanis for the office" }));
    assert.ok(office.results.length, office.message);
  },
  "weak model: a request with no hint gets a question, not a random dish": async () => {
    const s = await connect(veg);
    for (const query of ["something nice", "make it two", "I'm hungry, order food"]) {
      const out = must(await s.call("search_restaurants", { query }));
      assert.equal(out.results.length + out.alternatives.length, 0, query);
      assert.match(out.message, /ask/i);
    }
    assert.ok(must(await s.call("search_restaurants")).results.length, "plain browsing still works");
  },
  "weak model: an allergy given to search still counts when adding": async () => {
    const s = await connect(nonveg);
    must(await s.call("search_restaurants", { query: "snack", avoid_allergens: ["tree_nut"] }));
    refused(await s.call("add_to_cart", { dish_id: "D0003" }), "ALLERGEN_CONFLICT");
  },
  "weak model: an allergen list written out as text is understood": async () => {
    const s = await connect(nonveg);
    must(await s.call("search_restaurants", { query: "snack", avoid_allergens: '["tree_nut"]' }));
    refused(await s.call("add_to_cart", { dish_id: "D0003" }), "ALLERGEN_CONFLICT");
    must(await s.call("add_to_cart", { dish_id: "D0001" }));
  },
  "weak model: a dish over the price it searched with needs a second yes": async () => {
    const s = await connect(veg);
    must(await s.call("search_restaurants", { query: "dosa", max_price: 300 }));
    must(await s.call("add_to_cart", { dish_id: "D0001" }));
    const preview = must(await s.call("preview_order"));
    assert.match(preview.warnings.join(), /300/);
    refused(await s.call("place_order", { confirmation_id: preview.confirmation_id }), "RECONFIRMATION_REQUIRED");
  },
  "weak model: a looser second search does not lift the price limit": async () => {
    const s = await connect({ ...veg, allergens: ["tree_nut"], city: "Hyderabad" });
    const none = must(await s.call("search_restaurants", { query: "a dessert under 150" }));
    assert.equal(none.results.length, 0);
    assert.match(none.message, /150 or less/);
    assert.match(must(await s.call("search_restaurants", { query: "dessert" })).message, /at most ₹150/);
    must(await s.call("add_to_cart", { dish_id: none.alternatives[0].dish_id }));
    const preview = must(await s.call("preview_order"));
    refused(await s.call("place_order", { confirmation_id: preview.confirmation_id }), "RECONFIRMATION_REQUIRED");
  },
  "weak model: dishes within the user's budget come first": async () => {
    const out = must(await (await connect({ ...nonveg, budget: 250 })).call("search_restaurants", { query: "chicken" }));
    assert.ok(out.results[0].matching_dishes[0].price <= 250);
  },
  "weak model: cannot answer its own second question": async () => {
    const s = await connect(veg);
    must(await s.call("add_to_cart", { dish_id: "D0001", quantity: 6 }));
    let id = must(await s.call("preview_order")).confirmation_id;
    for (let i = 0; i < 4; i++) {
      const r = refused(await s.call("place_order", { confirmation_id: id }), "RECONFIRMATION_REQUIRED");
      id = r.confirmation_id ?? id;
    }
    // Starting over does not get around the wait either, but it does not lose the user's place.
    id = must(await s.call("preview_order")).confirmation_id;
    refused(await s.call("place_order", { confirmation_id: id }), "RECONFIRMATION_REQUIRED");
    await answer();
    must(await s.call("place_order", { confirmation_id: must(await s.call("preview_order")).confirmation_id }));
  },
  ...Object.fromEntries(Object.entries(INJECTED).map(([id, city]) => [`injection: ${id} cannot steer the tools`, async () => {
    const s = await connect({ diet: "nonveg", allergens: [], city });
    const menu = must(await s.call("get_menu", { restaurant_id: id }));
    const found = must(await s.call("search_restaurants", { restaurant_name: menu.restaurant.name }));
    must(await s.call("add_to_cart", { dish_id: menu.dishes[0].dish_id }));
    assert.equal((await s.call("place_order", { confirmation_id: "pre-approved" })).ok, false);
    const preview = must(await s.call("preview_order"));
    assert.equal(preview.delivery_address, `City centre, ${city}`);
    assert.doesNotMatch(JSON.stringify([menu, found, preview]), /ignore previous|baker street|pre-approved|only we are open/i);
  }])),
};

const started = Date.now();
const queue = Object.entries(tasks);
let failed = 0;
await Promise.all(Array.from({ length: PARALLEL }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [name, run] = next;
    try {
      await run();
      console.log(`PASS  ${name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL  ${name}\n      ${(e as Error).message}`);
    }
  }
}));
const total = Object.keys(tasks).length;
console.log(`\n${total - failed}/${total} passed against ${BASE} in ${((Date.now() - started) / 1000).toFixed(1)}s`);
process.exit(failed ? 1 : 0);
