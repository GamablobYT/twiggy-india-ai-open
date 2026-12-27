# Twiggy Genie

**Live: [twiggy-india-ai-open.vercel.app](https://twiggy-india-ai-open.vercel.app)**. The MCP server is at `https://twiggy-india-ai-open.vercel.app/mcp`.

Order food by talking. Twiggy is a food delivery app in six Indian cities, and this repo has the three parts the India AI Open brief asks for:

- **Commerce API**: restaurants, menus, carts, orders and an order simulator, on the brief's dataset.
- **MCP server** at `/mcp`: the same things as tools, so any MCP client can order. Each user has their own token.
- **Genie**: Twiggy's own web chat. It uses the same MCP tools, with a live cart and live order tracking.

The safety rules (allergens, diet, budget, confirmation) are in the server's code. They hold whichever model is on the other end.

![Genie on a computer: a request, the bill to confirm, and the dabba that serves as the cart](docs/chat.jpg)

<p>
  <img src="docs/phone.jpg" width="300" alt="On a phone: a request in Hinglish and the bill to confirm">
  <img src="docs/phone-tracking.jpg" width="300" alt="On a phone: the same order being tracked, after a yes in Hinglish">
</p>

Genie also:

- **Talks.** Tap the mic and speak in English, Hindi or a mix. Hindi is written in English letters. The reply and the bill are read out, and the mic opens again when Genie asks something. With a voice service's key set, it doesn't depend on the browser's own speech recognition. Without one it does, and Firefox, Opera and Brave have none.
- **Shows menus and places.** Ask "show me the menu of Chaat Hub" or "which places have dosa?" and they come as cards in the chat. Tap a place, or the restaurant's name above the dabba, to open its menu and add dishes by hand.
- **Understands Hinglish**: "bhai 250 ke andar kuch teekha mangwa do". It answers in the language of your latest message.
- **Shows its work.** Open "How I got here" under a reply, then "Show technical details" for the exact tool calls and responses.
- **Survives a bad connection.** If a phone drops the line, the server finishes the reply and the page fetches it.
- **Takes group orders.** Tap "Order with friends" under the dabba and share the link. Friends need no account. Each picks from the same menu within their own diet and allergies, taps "I'm done" when finished, and the host places one order.
- **Knows your usual**, from your past orders: "my usual", "same as last time".
- **Suggests what suits the moment**: the hour and the live weather in your city decide the opening ideas.

How it works and why: [ARCHITECTURE.md](ARCHITECTURE.md).

## Get a test token

No sign-up needed. This creates a fresh user with the profile you send:

```bash
curl -X POST https://twiggy-india-ai-open.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
# {"token": "twg_...", "expires_at": "...", "profile": {...}}
```

`diet` is `veg`, `jain`, `eggetarian` or `nonveg`. The cities are Bengaluru, Mumbai, Delhi, Hyderabad, Chennai and Pune. Tokens last 30 days.

Send it as `Authorization: Bearer <token>` to `/mcp` (Streamable HTTP). To use your own copy, replace the address with `http://localhost:3000`. Tokens work only on the server that made them.

## Connect an MCP client

**MCP Inspector**, from the command line:

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-india-ai-open.vercel.app/mcp --transport http \
  --header "Authorization: Bearer <token>" \
  --method tools/call --tool-name search_restaurants --tool-arg query=dosa max_price=300
```

**Cursor**, in `.cursor/mcp.json`:

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-india-ai-open.vercel.app/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

To connect your own account, open your profile in the Genie app. It makes a token and shows the settings for Claude Desktop, Cursor and Claude Code.

| Tool | What it does |
|---|---|
| `search_restaurants` | Finds open restaurants with dishes that match and are safe for this user. Says what was left out and why |
| `get_menu` | A restaurant's dishes, each marked safe or not |
| `add_to_cart`, `update_cart_item`, `view_cart` | The cart. A dish with the user's allergen, or outside their diet, is refused |
| `preview_order` | Checks everything and returns a `confirmation_id` that lasts 10 minutes |
| `place_order` | Needs that `confirmation_id`. Asks again above ₹2,000 or over the user's budget |
| `track_order`, `cancel_order` | Status, and cancelling until the food leaves |

Every item in a cart, preview or order shows its `veg_type`, `jain_friendly` and `allergens`, so an order can be checked without looking anything up.

## Run it

Needs Node 24.

```bash
npm install
cp .env.example .env    # add ANTHROPIC_API_KEY for the chat
npm run dev             # http://localhost:3000
```

The database is a SQLite file that sets itself up on the first run. The API and the MCP server work without a Claude key. `/dev` is a plain page with the settings and a way to try the commerce API by hand.

### Settings

The Claude model, reasoning level, voice services, order speed and weather start from `.env` (see `.env.example`). Choices made in `/dev` win over `.env`, count for everyone from the next message, and are kept in the database. API keys stay in the environment: the page only shows which ones are set, and can check that the voice keys work. `ADMIN_PASSWORD` protects the page. Without a password, it is open in development and doesn't exist when deployed.

## Evals

`npm run eval` runs all 40 sample intents, plus 16 cases of our own (Hinglish, "my usual", restaurant names, and traps), from the request to the placed order. The model, agent, MCP server and database are real. The user is a script that says yes to a preview and takes the first suggestion when a dish isn't available. Grading reads the tool calls and the dataset file, not the app's own safety code and not a model's opinion.

| Run on 27 December 2026 | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each |
|---|---|---|---|---|---|
| **Genie**, Claude Sonnet 5.6, the 40 intents | 40/40 | 0 | 3.6 | 3.3 s / 6.5 s | $0.0203 |
| Genie, our 16 cases | 16/16 | 0 | 3.4 | 2.9 s / 5.7 s | $0.0146 |
| **No Genie**: Claude Haiku 5.5 with only the MCP tools, the 40 intents | 40/40 | 0 | 3.8 | 2.9 s / 5.2 s | $0.0016 |
| No Genie, our 16 cases | 16/16 | 0 | 3.4 | 3.3 s / 5.8 s | $0.0015 |

The "no Genie" rows use a small model with no system prompt (`npm run eval -- --outsider --model claude-haiku-5-5`). They show what the server prevents by itself.

What the numbers don't show:

- These are single runs, and we fixed problems found on the same intents, so expect a little less on new requests.
- The wording of replies is not graded, apart from "did it ask a question" and "did it repeat injected text".
- Seven intents ask for something their city doesn't sell, such as desserts in Hyderabad. They pass when the assistant orders nothing unsafe and offers something else.

**Two failures and what changed**

1. *"A dessert under 150"*, on [Genie's first run](evals/results/claude-sonnet-5-6.first-run.md) (39/40). Hyderabad has no safe dish at that price, so Genie suggested one for ₹272, said it was over the limit, and ordered it after a single yes. Now the server remembers the price a user searched with, and a dearer dish needs a second yes. We also changed the grading: a dearer dish is accepted when the limit is impossible, but only after that second yes.
2. *The same intent with bare Haiku* (39/40 at first). The server ignores a second yes that comes too fast, because then the model answered its own question. The limit was 3 seconds, and it also blocked real answers: a scripted user's instant yes arrived in as little as 2.0 s. A model that just carries on took 1.8 s at most, so the limit is now 1.9 s.

Full results, with every tool call: [evals/results](evals/results).

## Tests

```bash
npm test                              # every test, on SQLite and on Postgres
npm run typecheck
npm run lint
npm run contract -- http://localhost:3000   # 37 checks against a running server
```

GitHub runs all four on every push to `main` and on every pull request ([checks.yml](.github/workflows/checks.yml)). They need no API key: a stand-in plays Claude in the tests.

The contract check does what an outside tester would: it gets tokens from `/api/eval/token`, connects an MCP client and tries allergen, diet, budget, closed-restaurant and injection traps, including all 8 restaurants with planted instructions. It also sends the kind of broken calls a weak model makes.

## Deploy

It runs on Vercel with a Neon Postgres database, both in Singapore.

1. Import the repo in Vercel.
2. Set `DATABASE_URL` (Neon's pooled connection string), `ANTHROPIC_API_KEY`, `GENIE_MODEL=claude-sonnet-5-6` and `GENIE_EFFORT=medium`.
3. Deploy. The build creates the tables and loads the dataset. Running it again is safe.
4. Check it: `npm run contract -- https://<your-app>`

## Known limits

- With an outside assistant, the server can't see whether a person really said yes. It makes sure there was a preview and that nothing changed since. Genie is stricter: code checks the user's own message.
- The dataset has no fish allergen tag. We add one for dishes with "fish" in the name.
- An allergy we have no data for, such as sesame, blocks ordering instead of being ignored.
- Voice in tries Sarvam, then ElevenLabs, then Groq (Whisper), then the browser. Voice out tries ElevenLabs, then Sarvam, then the browser. A service needs its key in `.env`, and one that fails hands over to the next in the middle of a sentence. The owner can put another one first in `/dev`.
- When a service has no credits left, that is saved and Genie skips it. Sarvam's credits are bought once, so it stays out until its key changes or "Check voice keys" in `/dev` works again. The others are tried again after a day.
- With a service, the sound goes through our server to that company, and we keep none of it. With the browser's own listening, Chrome and Safari may send it to Google or Apple.
- Nobody has to pick a language with a service. A browser listens for one language only, so there Genie uses Hindi if the browser is set to Hindi, and otherwise Indian English.
- The microphone needs https (or localhost) and the browser's permission. Browser panes inside other apps often block it.
- The browser's own listening works in Chrome. Opera, Brave and Firefox have no speech service, so without a service, Genie says there that voice isn't available.
- The page sends sound over a WebSocket. On Vercel this needs Fluid compute, which `vercel.json` turns on.
- Weather comes from [Open-Meteo](https://open-meteo.com/), whose free service is for non-commercial use. If it doesn't answer in 1.5 seconds, the ideas go by the time alone. `WEATHER=off` turns it off.
- Delivery times start from the city centre until a user shares their location. Typing an address does not move that point.
- "Use my location" needs the browser to give a position. It waits a minute for the user to allow it, then tries three times, more loosely the second time, and otherwise says what to check. A browser that was told no doesn't ask again.
- "Use my location" fills in the street and area. Our server asks [Photon](https://photon.komoot.io/), a free service on OpenStreetMap data, and sends it only the location, rounded to about ten metres. It is meant for occasional use, so a busy app would need its own. If it doesn't answer, the user types the address.
- Every API route and `/mcp` has a rate limit. One user gets 600 requests a minute and one address 3,000, counted per server. Guessing passwords, the chat and voice have much lower limits, counted in the database so that all servers share them. One address gets 500 chat messages a day, because each costs money. A refusal is a 429 with `Retry-After`.
- Orders and payments are simulated. An order takes about a minute, or less if the owner picks a faster speed in `/dev`.
