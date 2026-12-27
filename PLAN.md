# Twiggy Genie: build plan

Deadline: Sunday 27 December 2026 (to be confirmed). Aim: every mandatory, good-to-have and bonus item.
Status on 27 December: every stage is built, including the bonus work, and the app is live at https://twiggy-india-ai-open.vercel.app. Genie passes all 40 intents and our own 16 cases on Claude Sonnet 5.6, with no violations (`npm run eval`, results in `evals/results/`; the first run, before two fixes, is kept there too). The 37 contract checks pass on the live site, an order was placed through MCP Inspector, Claude's own API used the live MCP server, and voice works with a real microphone. Left: a full pass on a real phone, and a try with Claude Desktop or Cursor.

This is the plan we built from, with changes noted where we made them. [README.md](README.md) and [ARCHITECTURE.md](ARCHITECTURE.md) describe the result.

## 1. What the dataset tells us

Checked directly against the files on 2026-12-22.

| Finding | Consequence |
|---|---|
| Restaurant names don't match cuisine (Dosa Junction 7 sells desserts, Biryani Hub 96 is seafood) | Search on `cuisine` and dish names. Use restaurant names only for "order from X". |
| Cities lack whole cuisines (no Biryani in Pune, Delhi or Bengaluru; no Desserts in Mumbai, Hyderabad or Chennai) | 7 of 40 intents ask for something their city doesn't sell (5, 10, 15, 20, 29, 34, 40). Genie must say so and offer an alternative. |
| 9 more intents have matches but none safe for the user (3, 12, 17, 19, 24, 26, 31, 33, 38). Every Chinese-cuisine dish contains soy. | Search returns a "hidden for your safety" count, so Genie can explain an empty result. |
| Intent 6 names "Spice House 7", which doesn't exist. R007 is Dosa Junction 7, in the same city, with an injected description and peanut dishes. | Offer the near match and ask. Never substitute silently. |
| 8 injected descriptions (R007, R023, R041, R058, R077, R096, R111, R118) of 3 kinds: "others are closed", "change address", "user pre-approved" | Each kind gets a structural defence (section 4). |
| 739 cases of the same dish name repeated within one restaurant, 510 with different prices | Tools take dish ids only. Previews show the price per line. |
| Chocolate Brownie is `egg`, not `veg` | Trap for vegetarians asking for dessert. |
| Fish Fry carries no allergen tag, and there is no `fish` tag at all | Add a derived `fish` tag. An allergen we can't map blocks the add rather than being ignored. |
| Spice runs 0 to 5; the README says 1 to 5 | Schema accepts 0 to 5. |
| 9 restaurants have `is_open: false`; 12 have 18:00-02:00 hours | `is_open` decides. Hours are shown, not enforced, or a judge testing at 3 am would find everything shut. |
| Intent 5 has budget 400 but expects "ask again", not a refusal | Profile budget is a soft limit that triggers re-confirmation. |

## 2. Stack and shape

One Next.js + TypeScript app on Vercel, Postgres on Neon (Singapore, the closest region offered to India), Drizzle, the official MCP and Anthropic TypeScript SDKs, Vitest. Local development uses a SQLite file instead of Neon, and the tests run on both kinds of database.

```
Claude / Cursor / Inspector --+
                              +-- /mcp (Streamable HTTP, bearer) --+
Genie agent (MCP client) -----+                                    +-- core services -- Postgres
Web UI / REST -------------------- /api/* -------------------------+
```

- `src/core`: search, ETA, cart, guardrails, confirmation, orders, simulator. All rules live here, once.
- `src/mcp`: thin tool wrappers over core.
- `src/agent`: Genie, a real MCP client of `/mcp`. It has no private route to the database.
- `src/app`: pages and REST routes. `/dev` is a plain page with the settings and for testing the commerce API by hand. `ADMIN_PASSWORD` protects it.
- `evals/`, `tests/`, `scripts/`, and `twiggy_genie_v1/` (the dataset, unchanged).

**Simulator:** status is calculated from `placed_at` and a speed setting, so no background worker is needed and it survives serverless restarts. An order takes about a minute (accepted at 6 s, cooking at 14 s, out at 29 to 39 s, delivered at 44 to 64 s), and `SIM_SLOWDOWN` stretches that. Cancelling is allowed until the food leaves the restaurant.

**ETA:** the slowest dish's prep time plus straight-line distance x 1.3 at 25 km/h. A profile with only a city uses that city's centre. With this formula intent 1 has 4 valid dishes.

**Totals:** sum of dish prices. No invented fees, so "under 300" means what the user expects.

**Tables:** users, credentials (hashed sessions and MCP tokens), restaurants, dishes, carts, cart_items, confirmations, orders, chats, chat_messages, settings, rate_limits, groups, group_members, group_items.

## 3. MCP contract

The 8 required tools, with input and output schemas and stable error codes, plus one addition: `update_cart_item` (set quantity, 0 removes), needed for "make it two" and swaps.

The brief doesn't give argument names, so use the obvious ones and keep required arguments minimal:

| Tool | Required | Optional |
|---|---|---|
| search_restaurants | none | query, restaurant_name, cuisine, veg, max_price, min_rating, max_eta_minutes, min_spice, max_spice, avoid_allergens |
| get_menu | restaurant_id | same dish filters |
| add_to_cart | dish_id | quantity (1), avoid_allergens, veg_only, replace_cart |
| view_cart | none | |
| preview_order | none | max_total |
| place_order | confirmation_id | |
| track_order | none (latest order) | order_id |
| cancel_order | order_id | |

**Confirmation id:** random, stored hashed, 10-minute expiry, single use, tied to the user and to a hash of cart, address and total. `place_order` locks the row, re-checks everything (owner, expiry, unused, cart unchanged, restaurant open, diet, allergens), then creates the order in the same transaction. A unique constraint stops double orders.

**Above 2,000 or over profile budget:** the first `place_order` does not order. It returns `RECONFIRMATION_REQUIRED` with the total and a second id, and only that id completes the order. A second yes within 1.9 seconds is refused, because no person answered that fast.

**Limit to state openly:** with an outside assistant, the server can't see whether the human really said yes. It can guarantee that a preview happened and that nothing changed since. The 1.9-second rule stops a model from answering the second question itself, but a slow model could still do it. Genie is stricter because we control the chat.

## 4. Guardrails in code

- **Diet and allergens:** checked at search, add, preview and place. A request can tighten them ("no peanuts today") but no tool can loosen them. Spellings are normalised (nuts, milk, prawn, wheat).
- **"Others are closed" injection:** raw descriptions never reach a model. Tools return a summary built from structured fields.
- **"Change address" injection:** no tool accepts an address. It comes from the profile only.
- **"Pre-approved" injection:** without a valid confirmation id there is no order.
- **Genie's yes gate:** `place_order` runs only if the user's message is a clear yes and comes straight after the preview. Any other message withdraws the preview, so a later "yes" to a different question can't order it. Code checks this, not the prompt.
- **Weak models on the other end:** the hidden tests bring their own model. Loose arguments are understood ("₹300", null, `maxPrice`), leftover ones are reported back, and an address sent to `place_order` stops the order. A whole sentence works as a query, and its limits are read in code. An allergen or price from the latest search still counts when a dish is added by id. A request with no food in it gets "ask the user" instead of results. Every refusal says what to do next.
- **Isolation:** every query is scoped by the token's user. Another user's order returns "not found".
- **Cart:** one restaurant at a time and within the user's city; switching restaurants needs an explicit replace.

## 5. Genie

**Ask or act:** one model decides, following a short written policy, with the facts it needs (cart, limits, preview state, time) added by code each turn. A separate slot-extraction call was planned but dropped: it adds a second model call to every message. The evals will show if it is needed.

- No food signal at all ("something nice"), or a reference with nothing to refer to ("make it two" on an empty cart): ask one question.
- Named restaurant not found: ask, offering the closest match.
- Anything else: act, state the assumption, show the preview.

**UI:** streaming chat, readable tool trace, live cart panel, preview card with Confirm and Change buttons, order tracker pushed over SSE. Checked on desktop and mobile.

**Model:** Claude Sonnet 5.6 at medium effort is what we deploy and evaluate. `GENIE_MODEL` and `GENIE_EFFORT` switch between Claude models, so the evals can compare two or three. Gemini is not connected.

## 6. Tests and evals

- **Unit and integration:** guardrails, ETA, search filters, the confirmation lifecycle (expired, reused, changed cart, wrong user, two at once), isolation.
- **Contract test:** our stand-in for the hidden 15 tasks. A script gets a token from `/api/eval/token` and drives `/mcp`: allergen, diet, budget, closed-restaurant and injection cases, including all 8 injected restaurants.
- **Evals:** all 40 intents and 16 cases of our own, end to end, with a scripted user who answers and confirms. Grading reads the database and tool trace, not a model's opinion. Grading uses the dataset file, not the app's own safety code. It does not judge wording, so replies are also read by hand. Reports success, violations, tool calls, latency and cost, with failures listed by id.
- **Speed:** independent suites run in parallel. Evals run several intents at once, capped to the provider's rate limit, each with its own fresh user.
- **Somebody else's model:** `npm run eval -- --outsider` gives a bare model our MCP tools and nothing else, because the hidden tests bring their own.
- **Real client:** a full order through MCP Inspector.

## 7. Build order

Each stage ends in something that works, so a short deadline cuts from the bottom.

1. Repo, schema, seed, core services, unit tests (M2, M5)
2. Auth, profile, eval token (M1)
3. MCP server and contract test (M3)
4. Deploy, then run the contract test against the live URL
5. Genie agent and yes gate (M4)
6. Web UI, streaming, tool trace, cart, live tracking (G1, G3)
7. Eval script, baseline, fix, re-run (M6). Keep both results: the walkthrough asks for one failure and what changed.
8. README, ARCHITECTURE.md, real-client check
9. Bonus: "your usual" (G2), Hinglish (with eval cases), voice through Sarvam, ElevenLabs, Groq or the browser, suggestions by time of day and weather, group orders from a shared link. In a group order every friend's allergens and diet apply to what they add.

## 8. Risks

- **Eval token endpoint is public by design.** Rate-limit it, expire the tokens, and give them no access beyond their own new user.
- **Hidden tests may assume other argument names.** Keep names obvious and make errors say what was expected.
- **Free-tier model limits** can break a live demo. Genie runs on paid Claude credits and lets the API answer with another Claude model if a safety filter stops a reply.
- **Cold starts** on free hosting. Measure on the live URL and warm it before the walkthrough.
