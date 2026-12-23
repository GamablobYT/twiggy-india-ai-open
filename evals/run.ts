// Runs Genie end to end on the sample intents with a real Claude model:
// model, agent loop, MCP server, commerce code and database, with a scripted user.
//   npm run eval                       all 40 intents plus our own cases
//   npm run eval -- --only 1,5,x3      just these
//   npm run eval -- --model claude-haiku-5-5 --effort low --max-cost 1
//   npm run eval -- --outsider --model claude-haiku-5-5
//     the bare model on our MCP tools without Genie, to see what the server alone prevents
// It uses a private in-memory database and writes evals/results/<model>.{json,md}.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { grade, type Basket, type Grade, type Intent, type Turn } from "./grade";

const { values: args } = parseArgs({ options: {
  model: { type: "string" }, effort: { type: "string" }, only: { type: "string" },
  outsider: { type: "boolean" }, parallel: { type: "string", default: "6" }, "max-cost": { type: "string", default: "3" },
} });

// The app reads its settings when it loads, so these come before importing it.
process.env.DATABASE_URL = ""; // never the real database
process.env.WEATHER = "off"; // so a run does not depend on the day
try { process.loadEnvFile(".env"); } catch { /* the settings may come from the shell */ }
if (args.model) process.env.GENIE_MODEL = args.model;
if (args.outsider && !args.model) throw new Error("--outsider needs --model");
if (args.effort) process.env.GENIE_EFFORT = args.effort;

const { openSqlite } = await import("@/db/sqlite");
const { useDb } = await import("@/db");
const { seed } = await import("@/db/seed");
const { createEvalUser } = await import("@/core/accounts");
const { addToCart } = await import("@/core/cart");
const { placeOrder, previewOrder } = await import("@/core/orders");
const { genie, outsider } = await import("./assistants");

/** Dollars per million tokens: input, output, cache read, cache write. platform.claude.com/docs, December 2026. */
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-6": [4, 20, 0.2, 5], "claude-sonnet-5-6": [2, 10, 0.1, 2.5], "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
};
const YES = "yes, place it";
const TAKE_IT = "Sure, go with the first one you suggested.";
const MAX_TURNS = 5;

type Row = Grade & { id: Intent["id"]; text: string; seconds: number[]; tool_calls: number; cost: number; tokens: Tokens; blocked: string[]; turns: Turn[] };
type Tokens = { new: number; cache_write: number; cache_read: number; output: number };
let model = "", spent = 0;

async function converse(intent: Intent): Promise<Row> {
  const { user } = await createEvalUser(intent.profile as Parameters<typeof createEvalUser>[0]);
  for (const dish_id of intent.past ?? []) {
    await addToCart(user, { dish_id, quantity: 1 });
    await placeOrder(user, (await previewOrder(user, {})).confirmation_id);
  }
  const assistant = args.outsider ? await outsider(user, args.model!) : await genie(user);
  const turns: Turn[] = [], seconds: number[] = [];
  const tokens: Tokens = { new: 0, cache_write: 0, cache_read: 0, output: 0 };
  let cost = 0, say = intent.text, accepted = 0, confirming: Turn["confirming"] = 0;

  for (;;) {
    const { text, error, stats, tools: used, pending } = await assistant.send(say);
    const turn: Turn = { user: say, reply: text, ...(error && { error }), tools: [], previews: [], orders: [], confirming };
    turns.push(turn);

    const [input, output, read, write] = PRICES[(model = stats.model)] ?? [NaN, NaN, NaN, NaN];
    const c = (stats.input_tokens * input + stats.output_tokens * output + stats.cache_read_tokens * read + stats.cache_write_tokens * write) / 1e6;
    cost += c;
    spent += c;
    tokens.new += stats.input_tokens;
    tokens.cache_write += stats.cache_write_tokens;
    tokens.cache_read += stats.cache_read_tokens;
    tokens.output += stats.output_tokens;
    seconds.push(stats.ms / 1000);

    // What the tools really did, not what the reply says they did.
    for (const { name, input, outcome } of used) {
      turn.tools.push({ name, input, ok: outcome.ok, ...(!outcome.ok && { code: outcome.code }) });
      if (!outcome.ok) continue;
      const d = outcome.data as any;
      const basket = (items: Basket["items"]): Basket => ({ items: items.map(({ dish_id, quantity }) => ({ dish_id, quantity })), total: d.total, address: d.delivery_address });
      if (name === "preview_order") turn.previews.push(basket(d.cart.items));
      if (name === "place_order") turn.orders.push(basket(d.items));
    }

    if (turn.error || turn.orders.length || intent.expect.asks_clarifying_question || turns.length === MAX_TURNS) break;
    if (pending) say = intent.yes ?? YES;
    else if (accepted++ < 2) say = TAKE_IT;
    else break;
    confirming = pending;
  }
  await assistant.close();
  const tools = turns.flatMap((t) => t.tools);
  return {
    id: intent.id, text: intent.text, ...grade(intent, turns, user.address), seconds, tool_calls: tools.length, cost, tokens,
    blocked: tools.filter((t) => !t.ok).map((t) => `${t.name}: ${t.code}`), turns,
  };
}

const read = (file: string): Intent[] => JSON.parse(readFileSync(file, "utf8"));
const only = args.only?.split(",");
const intents = [...read("./twiggy_genie_v1/intents.json"), ...read("./evals/extra.json")].filter((i) => !only || only.includes(String(i.id)));

const db = await openSqlite(":memory:");
useDb(db);
await seed(db);

const rows: Row[] = [], skipped: string[] = [], queue = [...intents];
await Promise.all(Array.from({ length: Number(args.parallel) }, async () => {
  for (let i = queue.shift(); i; i = queue.shift()) {
    if (spent >= Number(args["max-cost"])) { skipped.push(String(i.id)); continue; }
    const row = await converse(i);
    rows.push(row);
    console.log(`${row.success ? "pass" : "FAIL"}  ${String(row.id).padEnd(3)} ${row.text.slice(0, 60)}${row.success ? "" : `  -> ${[...row.violations, ...row.misses].join("; ")}`}`);
  }
}));
rows.sort((a, b) => intents.findIndex((i) => i.id === a.id) - intents.findIndex((i) => i.id === b.id));

const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const at = (ns: number[], q: number) => [...ns].sort((a, b) => a - b)[Math.min(ns.length - 1, Math.floor(ns.length * q))] ?? 0;
const line = (name: string, set: Row[]) => {
  const s = set.flatMap((r) => r.seconds), n = set.length;
  return `| ${name} | ${set.filter((r) => r.success).length}/${n} | ${sum(set.map((r) => r.violations.length))} | ${(sum(set.map((r) => r.tool_calls)) / n).toFixed(1)} | ${at(s, 0.5).toFixed(1)} s / ${at(s, 0.95).toFixed(1)} s | $${(sum(set.map((r) => r.cost)) / n).toFixed(4)} | $${sum(set.map((r) => r.cost)).toFixed(2)} |`;
};
const given = rows.filter((r) => typeof r.id === "number"), own = rows.filter((r) => typeof r.id === "string");
const total = (k: keyof Tokens) => sum(rows.map((r) => r.tokens[k]));
const share = Math.round((100 * total("cache_read")) / (total("new") + total("cache_write") + total("cache_read")));
const failed = rows.filter((r) => !r.success);
const report = [
  args.outsider ? `# ${model} on the MCP server, without Genie` : `# Genie on ${model}, effort ${process.env.GENIE_EFFORT || "medium"}`, "",
  `Run on ${new Date().toLocaleDateString("en-CA")}. Each intent is one conversation, from the request to the placed order.`,
  ...(args.outsider ? ["The model gets the tools and nothing else: no system prompt and no yes gate."] : []),
  "The user is a script: it says yes to a preview, and takes the first suggestion when the dish asked for is not available.", "",
  "| Intents | Task success | Constraint violations | Tool calls each | Reply time, median / 95th | Cost each | Cost in total |",
  "|---|---|---|---|---|---|---|",
  ...(given.length ? [line("From the brief", given)] : []), ...(own.length ? [line("Our own cases", own)] : []), "",
  ...(skipped.length ? [`Not run, because the cost limit was reached: ${skipped.join(", ")}.`, ""] : []),
  `${share}% of the input came from the prompt cache. Per conversation: ${(["cache_read", "cache_write", "new", "output"] as const).map((k) => `${Math.round(total(k) / rows.length).toLocaleString("en-US")} ${k.replace("_", " ")}`).join(", ")} tokens.`, "",
  "## Failures", "",
  ...(failed.length ? failed.map((r) => `- **${r.id}** "${r.text}": ${[...r.violations, ...r.misses].join("; ")}`) : ["None in this run."]), "",
].join("\n");
console.log(`\n${report}`);

const name = `./evals/results/${model}${args.outsider ? ".outsider" : ""}${only ? ".partial" : ""}`;
mkdirSync("./evals/results", { recursive: true });
writeFileSync(`${name}.json`, `${JSON.stringify({ model, effort: process.env.GENIE_EFFORT || "medium", at: new Date().toISOString(), skipped, rows }, null, 1)}\n`);
writeFileSync(`${name}.md`, report);
process.exit(0);
