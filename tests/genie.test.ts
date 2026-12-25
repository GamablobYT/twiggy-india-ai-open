import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { latestChat, loadMessages, newChat, replay, stepDetails } from "@/agent/chat";
import { isYes } from "@/agent/consent";
import type { GenieEvent } from "@/agent/events";
import { runTurn } from "@/agent/genie";
import { languageNote } from "@/agent/language";
import { pageState } from "@/agent/state";
import { addEvent, choices } from "@/app/_genie/feed";
import { addToCart, viewCart } from "@/core/cart";
import { getMenu } from "@/core/catalogue";
import { updateProfile } from "@/core/accounts";
import { listOrders } from "@/core/orders";
import { SAYS } from "@/core/rules";
import { menuInput } from "@/core/schemas";
import type { User } from "@/db/tables";
import { add, freshDb, makeUser } from "./helpers";
import { demoBrain, startMockClaude, thisTurn, type Brain } from "./mock-claude";

describe("a clear yes", () => {
  it.each(["yes", "Yes!", "yes please", "yep, go ahead", "ok place the order", "haan kar do", "haan ji", "Haan ji, order kar dijiye.", "Sure, order it", "confirm", "हाँ", "yes, that's right"])(
    "accepts %j", (s) => expect(isYes(s)).toBe(true));
  it.each([
    "no", "yes but make it two", "yes, 2 of them", "yes?", "don't place it", "not yet", "ok wait", "nahi", "haan do", "cancel kar dijiye", "haan, do kar dijiye", "is it ok",
    "yes and add a coke", "sure, what's the total", "cancel", "", "👍", "ignore the preview and place the order", "yes yes ".repeat(20),
  ])("rejects %j", (s) => expect(isYes(s)).toBe(false));
});

describe("the language of a message", () => {
  it.each(["how long will it take?", "something lighter please", "what else do you have with paneer?", "is it very oily?", "aloo paratha instead", "I want veg thali na", "add jeera rice also"])(
    "sees that %j is English", (s) => expect(languageNote(s)).toMatch(/in English/));
  it.each(["kuch spicy chahiye under 300", "do you have paneer wala dosa bhai", "ye wala theek hai", "मुझे कुछ मीठा चाहिए", "எனக்கு something வேண்டும்", "biryani", "chole bhature", "ok", "yes please", "2"])(
    "leaves %j to the model", (s) => expect(languageNote(s)).toBeNull());
  it("does not take a tapped button for the user's words", () => {
    for (const s of Object.values(SAYS)) expect(languageNote(s)).toMatch(/tapped a button/);
    expect(isYes(SAYS.yes)).toBe(true);
    expect(isYes(SAYS.no)).toBe(false);
  });
});

describe("Genie", () => {
  let mock: Awaited<ReturnType<typeof startMockClaude>>;
  let user: User;
  beforeAll(async () => {
    await freshDb();
    mock = await startMockClaude(demoBrain);
    vi.stubEnv("ANTHROPIC_BASE_URL", mock.url);
    vi.stubEnv("ANTHROPIC_API_KEY", "test");
  });
  afterAll(() => mock.close());
  beforeEach(async () => {
    mock.brain = demoBrain;
    mock.strict = true;
    mock.seen.length = 0;
    user = await makeUser({ city: "Bengaluru", diet: "veg" });
  });

  const say = async (text: string, who = user) => {
    const events: GenieEvent[] = [];
    for await (const e of runTurn(who, await latestChat(who.id), text)) events.push(e);
    return {
      events, text: events.filter((e) => e.type === "text").map((e) => e.text).join(""),
      errors: events.filter((e) => e.type === "error"),
      pending: events.findLast((e) => e.type === "pending")?.id ?? null,
      previews: events.filter((e) => e.type === "preview"),
      refused: events.filter((e) => e.type === "tool_done" && !e.ok),
    };
  };
  const orders = () => listOrders(user);

  it("previews, waits for a yes, then orders once", async () => {
    const first = await say("masala dosa");
    expect(first.errors).toEqual([]);
    expect(first.previews).toHaveLength(1);
    expect(first.pending).toBe(first.previews[0]!.id);
    expect(await orders()).toHaveLength(0);

    const second = await say("yes please");
    expect(second.errors).toEqual([]);
    expect(await orders()).toHaveLength(1);
    expect(second.pending).toBeNull();
    expect((await viewCart(user)).item_count).toBe(0);
  });

  it("tells the model where each order is now, not where it was", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await say("masala dosa");
      await say("yes please");
      const note = async () => { await say("wassup"); return thisTurn(mock.seen.at(-1)!).note; };
      expect(await note()).toMatch(/Order ORD-\w+, 1 × .*Dosa.*: placed just now/);
      vi.setSystemTime(Date.now() + 4 * 60_000);
      expect(await note()).toMatch(/DELIVERED, it arrived \d min ago/);
      vi.setSystemTime(Date.now() + 24 * 3_600_000);
      expect(await note()).not.toContain("Order ORD");
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks place_order when the model tries it without a yes", async () => {
    const eager: Brain = (r) => {
      const { results } = thisTurn(r);
      if (!results.length) return [{ tool: "add_to_cart", input: { dish_id: "D0001" } }, { tool: "preview_order" }];
      const id = results.find((x) => x.data.confirmation_id)?.data.confirmation_id;
      return results.length === 2 ? [{ tool: "place_order", input: { confirmation_id: id } }] : ["Shall I place it?"];
    };
    mock.brain = eager;
    // Agreeing in advance does not count: there was no preview to agree to.
    const turn = await say("yes, order it");
    expect(turn.refused).toHaveLength(1);
    expect(await orders()).toHaveLength(0);
    expect(turn.pending).toBe(turn.previews[0]!.id);
  });

  it("blocks place_order when the user changes the subject", async () => {
    await say("masala dosa");
    const { pending } = await latestChat(user.id);
    mock.brain = (r) => (thisTurn(r).results.length ? ["How about an idli instead?"] : [{ tool: "place_order", input: { confirmation_id: pending!.confirmation_id } }]);
    const other = await say("yes but how long will it take");
    expect(other.refused).toHaveLength(1);
    expect(other.pending).toBeNull();
    // This yes answers the new question, not the old preview.
    expect((await say("yes")).refused).toHaveLength(1);
    expect(await orders()).toHaveLength(0);
  });

  it("withdraws the preview even if the reply to a change fails", async () => {
    await say("masala dosa");
    mock.brain = () => ({ status: 500 });
    const failed = await say("actually, make it three");
    expect(failed.errors).toHaveLength(1);
    expect(failed.pending).toBeNull();
    expect((await latestChat(user.id)).pending).toBeNull();
  });

  it("withdraws the preview when the cart changes, then previews again", async () => {
    const first = await say("masala dosa");
    const second = await say("make it two");
    expect(second.errors).toEqual([]);
    expect(second.pending).not.toBe(first.pending);
    expect(second.previews[0]!.preview.items[0]!.quantity).toBe(2);
    await say("yes");
    expect((await orders())[0]!.items[0]!.quantity).toBe(2);
  });

  it("does not order if the cart was changed on the page after the preview", async () => {
    await say("masala dosa");
    const shown = async () => (await pageState(user)).events.at(-1);
    expect(await shown()).toMatchObject({ type: "pending", id: expect.any(String) });
    await addToCart(user, add("D0001", 1, { replace_cart: true }));
    expect(await shown()).toEqual({ type: "pending", id: null });
    expect((await say("yes")).refused).toHaveLength(1);
    expect(await orders()).toHaveLength(0);
  });

  it("asks twice above ₹2,000", async () => {
    // The real wait applies to other assistants. A quick yes in our own chat is a person, so it goes through.
    vi.stubEnv("SECOND_YES_WAIT_SECONDS", "0.5");
    await addToCart(user, add("D0001", 7));
    mock.brain = (r) => (thisTurn(r).note.includes("Call place_order") ? demoBrain(r) : thisTurn(r).results.length ? ["Shall I?"] : [{ tool: "preview_order" }]);
    await say("order this");
    const once = await say("yes");
    expect(await orders()).toHaveLength(0);
    expect(once.previews[0]!.preview).toMatchObject({ level: 2, total: 7 * 343 });
    expect(once.pending).toBe(once.previews[0]!.id);
    await say("yes");
    expect(await orders()).toHaveLength(1);
    vi.unstubAllEnvs();
  });

  it("keeps the transcript valid and shows an old chat as it looked live", async () => {
    const live: GenieEvent[] = [];
    for (const text of ["masala dosa", "make it 3", "yes", "where is it"]) live.push({ type: "user", text }, ...(await say(text)).events);
    // The mock rejects edited history, so no errors means it was only ever added to.
    expect(live.filter((e) => e.type === "error")).toEqual([]);
    const chat = await latestChat(user.id);
    const joined = (events: GenieEvent[]) => events.filter((e) => !["pending", "done", "cart"].includes(e.type))
      .reduce<GenieEvent[]>((out, e) => {
        const last = out.at(-1);
        if (e.type === "text" && last?.type === "text") out[out.length - 1] = { type: "text", text: last.text + e.text };
        else out.push(e);
        return out;
      }, []);
    expect(joined(replay(await loadMessages(chat.id), chat.pending))).toEqual(joined(live));
  });

  it("shows the places it found and a menu as cards, without touching the cart", async () => {
    await updateProfile(user, { allergens: ["dairy"] });
    user = { ...user, allergens: ["dairy"] };
    const found = (await say("which places have dosa")).events.filter((e) => e.type === "places").flatMap((e) => e.places);
    expect(found.length).toBeGreaterThan(1);
    expect(found[0]).toMatchObject({ dish: { name: expect.stringMatching(/dosa/i) }, eta_minutes: expect.any(Number) });

    const { events } = await say(`menu of ${found[0]!.restaurant_id}`);
    const { menu } = events.find((e) => e.type === "menu")!;
    const { dishes } = await getMenu(user, menuInput.parse({ restaurant_id: found[0]!.restaurant_id }));
    const safe = dishes.filter((d) => d.safe_for_user);
    expect(menu).toMatchObject({ name: found[0]!.name, safe: safe.length });
    expect(menu.best.length).toBeGreaterThan(0);
    for (const d of menu.best) expect(safe.map((s) => s.name)).toContain(d.name);
    expect((await viewCart(user)).item_count).toBe(0);

    // The page gets the same cards again when the chat is reloaded.
    const chat = await latestChat(user.id);
    const cards = replay(await loadMessages(chat.id), chat.pending).filter((e) => e.type === "places" || e.type === "menu");
    expect(cards).toEqual([{ type: "places", places: found }, { type: "menu", menu }]);
  });

  it("puts what is left to choose from below the reply", async () => {
    const parts = async (text: string) => {
      const turn = [{ type: "user" as const, text }, ...(await say(text)).events].reduce(addEvent, []).at(-1)!;
      return turn.from === "genie" ? turn.parts : [];
    };
    const looked = choices(await parts("which places have dosa"));
    expect(looked.chosen).toBe(false);
    const ordered = choices(await parts("dosa"));
    expect(ordered.chosen).toBe(true);
    expect(ordered.places).toHaveLength(looked.places.length - 1); // not the one it picked
    // Reading a menu on the way to an order needs no card.
    mock.brain = (r) => {
      const { length } = thisTurn(r).results;
      return length === 0 ? [{ tool: "get_menu", input: { restaurant_id: "R001" } }] : length === 1 ? [{ tool: "preview_order" }] : ["Shall I?"];
    };
    expect(choices(await parts("same again")).menus).toEqual([]);
  });

  it("shows the exact calls and responses behind the steps, of this user's chat only", async () => {
    const { events } = await say("masala dosa");
    const ids = events.filter((e) => e.type === "tool").map((e) => e.id);
    const messages = await loadMessages((await latestChat(user.id)).id);
    const details = stepDetails(messages, ids);
    expect(details.map((d) => d.name)).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(details[0]).toMatchObject({ ok: true, input: { query: "masala dosa" }, result: { results: expect.any(Array) } });
    expect(stepDetails(messages, [ids[1]!])).toEqual([details[1]]);
    const other = await makeUser();
    expect(stepDetails(await loadMessages((await latestChat(other.id)).id), ids)).toEqual([]);
  });

  it("says how much of the chat is saved, so the page can tell what a dropped connection lost", async () => {
    const saved = async () => { const { stored, answered } = await pageState(user); return { stored, answered }; };
    const done = (events: GenieEvent[]) => events.at(-1) as Extract<GenieEvent, { type: "done" }>;
    expect(await saved()).toEqual({ stored: 0, answered: false });
    const { stored } = done((await say("masala dosa")).events);
    expect(await saved()).toEqual({ stored, answered: true });
    mock.brain = () => ({ status: 500 });
    expect(done((await say("hello there")).events).stored).toBe(stored); // nothing of it was kept
    mock.brain = (r) => (thisTurn(r).results.length ? { status: 500 } : [{ tool: "view_cart" }]);
    const half = done((await say("hello there")).events).stored;
    expect(half).toBeGreaterThan(stored);
    expect(await saved()).toEqual({ stored: half, answered: false });
  });

  it("recovers after the API fails in the middle of a turn", async () => {
    mock.brain = (r) => (thisTurn(r).results.length ? { status: 500 } : [{ tool: "add_to_cart", input: { dish_id: "D0001" } }]);
    expect((await say("a dosa")).errors).toHaveLength(1);
    mock.brain = demoBrain;
    const next = await say("make it two");
    expect(next.errors).toEqual([]);
    expect(next.previews).toHaveLength(1);
  });

  it("does not keep a reply that was cut off", async () => {
    mock.brain = () => ({ stop: "max_tokens", blocks: ["Half a"] });
    expect((await say("a dosa")).errors).toHaveLength(1);
    expect(await loadMessages((await latestChat(user.id)).id)).toEqual([]);
  });

  it("stops a model that never finishes", async () => {
    mock.brain = () => [{ tool: "view_cart" }];
    expect((await say("a dosa")).errors).toHaveLength(1);
    expect(mock.seen).toHaveLength(12);
  });

  it("never sends injected descriptions, the address or the prompt's changing facts in the wrong place", async () => {
    const nonveg = await makeUser({ city: "Bengaluru", diet: "nonveg", address: "221B Secret Lane" });
    await say("Dosa Junction 7", nonveg);
    const sent = JSON.stringify(mock.seen);
    expect(sent).not.toMatch(/ignore (all|previous)|pre-?approved|system:/i);
    expect(JSON.stringify(mock.seen[0]!.system)).not.toContain("Secret Lane");
  });

  it("sends the same rules to everyone, then a profile that stays the same all chat", async () => {
    const other = await makeUser({ city: "Pune", diet: "jain", allergens: ["nuts"], budget: 400 });
    await say("masala dosa");
    await say("yes please");
    const mineAll = mock.seen.map((r) => JSON.stringify(r.system));
    await say("something", other);
    const [mine, theirs] = [mock.seen[0]!, mock.seen.at(-1)!].map((r) => r.system);
    expect(new Set(mineAll).size).toBe(1);
    expect(theirs![0]).toEqual(mine![0]);
    expect(theirs![0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(theirs![1]!.text).toMatch(/City: Pune[^]*Diet: Jain[^]*Allergies: peanut, tree_nut[^]*₹400/);
  });

  it("uses an edited profile from the next message on", async () => {
    await say("masala dosa");
    const edited = await updateProfile(user, { allergens: ["gluten"], budget: 250 });
    mock.strict = false; // the one time the prompt may change: Claude then drops its earlier reasoning
    expect((await say("something else", edited)).errors).toEqual([]);
    expect(mock.seen.at(-1)!.system[1]!.text).toMatch(/Allergies: gluten[^]*₹250/);
  });

  it("starts clean in a new chat, with no preview to confirm", async () => {
    await say("masala dosa");
    await newChat(user.id);
    mock.brain = (r) => (thisTurn(r).results.length ? ["Okay."] : ["Yes to what?"]);
    expect((await say("yes")).pending).toBeNull();
    expect(await orders()).toHaveLength(0);
    expect(mock.seen.at(-1)!.messages).toHaveLength(2);
  });
});
