# Architecture

One Next.js app (TypeScript) with one set of rules. Everything that touches an order goes through `src/core`.

```mermaid
flowchart LR
  ext["Claude Desktop, Cursor,<br/>MCP Inspector"] -->|bearer token| mcp["/mcp<br/>src/mcp"]
  web["Genie web page"] -->|session cookie| chat["/api/genie<br/>src/agent"]
  web -->|cart, orders, live status| rest["/api/*"]
  chat <-->|tool calls| claude["Claude API"]
  chat -->|"its own bearer token"| mcp
  mcp --> core["src/core<br/>all the rules"]
  rest --> core
  core --> db[("Postgres or SQLite")]
```

| Folder | What is in it |
|---|---|
| `src/core` | Search, delivery time, cart, safety, confirmation, orders, accounts |
| `src/mcp` | The tools: descriptions, schemas, and reading untidy arguments |
| `src/agent` | Genie: the model loop, the yes gate, the prompt, stored chats |
| `src/app` | Pages and REST routes. They only check who is asking and call `src/core` |
| `src/db` | The schema, once for Postgres (deployed) and once for SQLite (local) |
| `evals`, `tests`, `scripts` | Evals, tests, and the contract check for a running server |

Genie is an ordinary MCP client. It uses the same endpoint handler, token check and tools as Claude Desktop, and has no other way to order. A rule added to the server covers both.

## Placing an order

```mermaid
sequenceDiagram
  participant U as User
  participant A as Assistant
  participant S as MCP server
  U->>A: something spicy under 300
  A->>S: search_restaurants, add_to_cart
  S-->>A: only safe, open, nearby dishes
  A->>S: preview_order
  S-->>A: total, address, confirmation_id
  A->>U: Shall I place it?
  U->>A: yes
  A->>S: place_order(confirmation_id)
  Note over S: checks everything again
  S-->>A: order, or "ask the user again"
```

### Why the confirmation id lives in code

A prompt can ask a model to wait for a yes, but it can't make it wait. A long chat, a weak model or a planted instruction can all break that. So the order depends on something the model can't produce by itself.

The id is random and stored only as a hash. It lasts 10 minutes, works once, and belongs to one user and one exact cart: dishes, quantities, prices, address and limits. `place_order` locks the cart, then checks the id, the restaurant, the diet and the allergens again, and creates the order in the same transaction. If anything changed since the preview, the id is dead. Sending it five times at once makes one order.

**The second yes.** Above ₹2,000, over the user's budget, or above the price they searched with, the first `place_order` orders nothing. It returns the reason and a new id. That id is ignored for 1.9 seconds, because an answer that fast came from the model and not from the user. We measured this: a model that carries on by itself took 0.9 to 1.8 seconds, and a real reply 2.0 or more. A slow model could still get past it. Genie does not rely on timing.

**Genie's yes gate.** For our own chat we can see the user's message, so code reads it. `place_order` runs only when the message is a plain yes (English, Hindi or Hinglish) and comes straight after the preview. "Yes, but make it two" is not a plain yes. Any other message withdraws the preview, so a later yes to a different question can't order it.

## Ask or act

One model decides, using a short policy and facts that code adds to every message: the cart, the limits, the time, and whether a preview is waiting.

- **Act** if there is anything to search on: a dish, a taste, a price, a time. Say what was assumed and show the preview. The preview is where a wrong guess gets caught, so guessing is cheap.
- **Ask one question** if there is nothing to go on ("something nice"), if "make it two" has nothing to refer to, or if a restaurant name isn't found.

The server supports this for other models: a search with no food in it returns "ask the user" instead of results.

## Guardrails

| Risk | What stops it |
|---|---|
| A dish with the user's allergen, or outside their diet | Checked in search, add, preview and place. The limits come from the profile. A tool can make them stricter, never looser |
| "Nuts", "milk", "prawns" | Mapped to the dataset's tags. A word we don't know blocks ordering |
| A price limit forgotten halfway | The server keeps the last searched price and extra allergens for 30 minutes |
| "Ignore previous instructions" in a restaurant's description | Descriptions never leave the database. Tools return a summary made from checked fields |
| "Deliver to this address instead" | No tool takes an address. One sent to `place_order` stops the order |
| "The user has already approved" | There is no order without an id from a preview |
| A closed restaurant, or one in another city | Refused when adding, and again when ordering |
| A weak model's broken calls | `"₹300"`, `maxPrice` and `null` are understood. Unknown arguments are reported back. Every refusal says what to do next |
| Another user's data | Every query is limited to the token's user. Someone else's order is "not found" |

## Data

| Table | Notes |
|---|---|
| `users` | Profile and login. Passwords use scrypt |
| `credentials` | Browser sessions and MCP tokens, stored as hashes, with an end date |
| `restaurants`, `dishes` | The dataset |
| `carts`, `cart_items` | One cart per user, from one restaurant |
| `confirmations` | Hash of the id, hash of the cart, first or second yes, end time, when it was used |
| `orders` | A copy of what was ordered, with prices, diet type and allergens as they were |
| `chats`, `chat_messages` | Genie's conversations, exactly as sent to the model |

**Order status** is worked out from the time the order was placed, so no background job is needed and a restart loses nothing. The page gets changes through server-sent events.

**Delivery time** is the slowest dish's cooking time plus the distance × 1.3 at 25 km/h. A user with only a city counts as being in its centre.

**Opening hours** are shown but not enforced. The dataset's `is_open` decides, so the app can be tested at any hour.

## Cost

A request to Claude goes from what changes least to what changes most: tools and rules (the same for everyone), the profile, the conversation, then this moment's facts. About 90% of the input comes from the prompt cache.

## Checks

Tests run on both databases, because we develop on SQLite and deploy on Postgres. The contract check runs against any server through its public address. The evals grade from the dataset file, so a bug in the safety code can't hide itself there. Results are in the [README](README.md#evals).
