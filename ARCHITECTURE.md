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

One model decides, using a short policy and facts that code adds to every message: the cart, the limits, the time, where each order is right now, and whether a preview is waiting.

- **Act** if there is anything to search on: a dish, a taste, a price, a time. Say what was assumed and show the preview. The preview is where a wrong guess gets caught, so guessing is cheap.
- **Restaurant names** work without their number: "Chaat Hub" finds Chaat Hub 1. If two in the city share the name, Genie asks which one, unless the user named a dish: then it takes the better match and says which. If the user gave the number and that restaurant lacks the dish, Genie asks, and offers it from the other one if it can. If no restaurant here has the number given, Genie says so and uses the one with that name, or asks if two could serve it.
- **Ask one question** if there is nothing to go on ("something nice"), if "make it two" has nothing to refer to, or if a restaurant name isn't found.

The server supports this for other models: a search with no food in it returns "ask the user" instead of results.

## Beyond the basics

**Your usual.** Code counts the dishes in a user's past orders; nothing is guessed by a model and nothing extra is stored. "My usual" is an ordinary search limited to those dishes, so it goes through the same checks. A dish that a new allergy rules out is refused, however often it was ordered.

**Menus and places in the chat** are drawn from the tool results by code (`toolCards` in `src/agent/events.ts`), so the model can't get a price or a name wrong in them, and a reloaded chat shows the same cards. Adding a dish by hand goes through the same `addToCart` checks as Genie does. It changes the cart, so a preview made before it can no longer be confirmed.

**Time and weather** only choose what to suggest first. Each idea is searched for before it is shown, so every one can be ordered by that user. Only the city's centre is sent to the weather service.

**Voice** turns speech into text and sends it like a typed message, so the yes gate is the same. Our server does the listening with Sarvam, ElevenLabs or Groq and the talking with ElevenLabs or Sarvam, so their keys never reach a page. The browser's own speech features stand in when no service can.

`src/core/voice-plan.ts` decides the order. It leaves out a service without a key or without credits. Used-up credits are a row in the settings table, saved the moment a service says so, with a fingerprint of the key so that a new key counts at once. Only a clear "no credits" answer counts. A wrong key, a busy service or a dropped line only moves this one request to the next service.

Listening is live (`src/core/live-speech.ts`). The page sends sound over a WebSocket while the user speaks, our server passes it on, and the service works out the language and the end of the sentence. The server holds the sound until the text comes, so if a service fails halfway, the next one hears the whole sentence. The guesses along the way are only shown in the message box. They are often wrong for Hindi, so only the final text is sent to Genie. Next.js has no WebSocket routes of its own: on Vercel the route uses `upgradeWebSocket()`, and `src/local-websockets.ts` gives the same thing to `next dev` and `next start`. The route checks the login and that the page is ours, because any site can open a WebSocket with a user's cookie.

**Hindi speech is written in English letters** ("mujhe kuch teekha chahiye"), because Genie answers in the script it reads, and most people who speak Hindi to an app also type it that way. Sarvam does this itself. For the other services code does it (`src/core/hinglish.ts`), and it also tells the voices when English letters spell Hindi. Sarvam's voice reads such text a little less well than Devanagari. Messages typed in Devanagari stay in it, and so do their replies.

Groq has no live service, so our server listens for the pause and sends it a recording. One with no speech in it is not sent. Parts that Whisper itself marks as silence are dropped, because an invented "yes" could order food. If no service can read a sentence, the browser reads the rest of that reply. The bill is read out by code, not left to the model, so a listener hears the total before saying yes.

**Settings** (`src/core/settings.ts`) come from `.env`, and a choice in the `/dev` panel wins. Choices are rows in the database, read on every use, because servers on Vercel share nothing else. The panel offers a fixed list for each setting and can't read or change keys. Its password lives in `ADMIN_PASSWORD`, and its cookie is signed with that password, so changing the password logs everyone out.

**Dropped connections.** Phones cut the stream when the screen locks or the signal goes. The server finishes the reply anyway, and the last event of every stream says so, so a stream without it was cut off. The page then asks for the saved chat until the answer is there (`src/app/_genie/recover.ts`). It never sends a message again by itself, because the first one may have changed the cart.

**The language of a reply** follows the user's latest message. The model alone keeps to the language a chat began in, so code spots plain English and says so in the app's note (`src/agent/language.ts`). Anything less clear is left to the model.

**Hinglish** is mostly the model's job. Search also understands the common words and the word order ("300 ke andar", "dairy nahi"), for models that pass the sentence on as it is.

**Group orders.** Friends' dishes are stored apart from the host's, and join the cart whenever it is read. So the preview, the confirmation id, the totals and the order cover them with no second path. These rules make it safe:

- Each dish is checked against the person who chose it, when it is added, at the preview and at the order. The host's diet doesn't limit a friend, and a friend's dish never becomes the host's "usual".
- A dish added after the preview changes the cart, so the old yes no longer counts.
- A friend can say they are done, and undo it until the host closes or orders. The preview names anyone still choosing, but the host doesn't have to wait.
- Only the host can order. Friends have a cookie for that one group. The link shows no address, and nobody sees another person's allergies. Names are short and letters only, because the model reads them.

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
| Floods, password guessing, and strangers spending our Claude credits | Every route goes through `route()`, which has a limit, and a test fails if one doesn't. Costly requests are also counted in the database, so all servers share the count |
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
| `groups`, `group_members`, `group_items` | A shared order: the link's code, each friend's limits, and what they added |
| `chats`, `chat_messages` | Genie's conversations, exactly as sent to the model |
| `settings` | What the owner chose in `/dev` |
| `rate_limits` | Recent counts for costly requests, under a hash of the address or email |

**Order status** is worked out from the time the order was placed, so no background job is needed and a restart loses nothing. The page gets changes through server-sent events.

**Delivery time** is the slowest dish's cooking time plus the distance × 1.3 at 25 km/h. A user with only a city counts as being in its centre. "Use my location" moves that point and looks up the street and area for the address box. Nothing is saved until the user has checked it.

**Opening hours** are shown but not enforced. The dataset's `is_open` decides, so the app can be tested at any hour.

## Cost

A request to Claude goes from what changes least to what changes most: tools and rules (the same for everyone), the profile, the conversation, then this moment's facts. About 90% of the input comes from the prompt cache.

## Checks

Tests run on both databases, because we develop on SQLite and deploy on Postgres. GitHub runs them on every push, with the linter, the type check, and the contract check on a production build. The contract check runs against any server through its public address. The evals grade from the dataset file, so a bug in the safety code can't hide itself there. Results are in the [README](README.md#evals).
