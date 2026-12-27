"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { GenieEvent } from "@/agent/events";
import type { PageState } from "@/agent/state";
import { MAX_MESSAGE, MAX_QUANTITY, SAYS } from "@/core/rules";
import type { CartOutput, DishView, OrderOutput } from "@/core/schemas";
import { cartWithWanted, useAmounts, type Want } from "./amounts";
import { api, rupees } from "./api";
import { Arrow, Cooker, Lamp, Mic, MiniDabba } from "./art";
import { HEADLINE, isOver, Journey, Preview, SHORT, Steps, Tracker } from "./cards";
import { Dabba, Tier, useLidInSlot } from "./dabba";
import { addEvent, choices, type Part } from "./feed";
import { Friends, type GroupReply } from "./friends";
import { MenuPeek, MenuSheet, Places } from "./menu";
import { ProfileDialog } from "./profile";
import { allergenName, DIET_NAMES, type Profile } from "./profile-fields";
import { DROPPED, recover, type Check } from "./recover";
import { billAloud, useVoice } from "./voice";

const pendingIn = (events: GenieEvent[]) => events.findLast((e) => e.type === "pending")?.id ?? null;
const CART = "cart";
/** A finished order stays on the shelf this long, unless it is put away first. */
const LINGER_MS = 5 * 60_000;
const byId = (orders: OrderOutput[]) => Object.fromEntries(orders.map((o) => [o.order_id, o]));

export function Genie({ initial }: { initial: PageState }) {
  const [profile, setProfile] = useState(initial.profile);
  const [feed, setFeed] = useState(() => initial.events.reduce(addEvent, []));
  /** The cart as the server last sent it. The ref has it before the next render, for changes that follow at once. */
  const [serverCart, showCart] = useState(initial.cart);
  const newest = useRef(initial.cart);
  function setCart(next: CartOutput) {
    newest.current = next;
    showCart(next);
  }
  const [group, setGroup] = useState(initial.group);
  const [orders, setOrders] = useState(() => byId(initial.orders));
  const [shelf, setShelf] = useState(initial.shelf); // newest first
  const [picked, setPicked] = useState(CART);
  const [pending, setPending] = useState(() => pendingIn(initial.events));
  const [{ ideas, moment }, setIdeas] = useState<Pick<PageState, "ideas" | "moment">>(initial);
  const [busy, setBusy] = useState(false);
  const [dropped, setDropped] = useState(false);
  const stored = useRef(initial.stored); // how many of the chat's messages the server has
  const [draft, setDraft] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelError, setPanelError] = useState("");
  const [profileOpen, setProfileOpen] = useState(false);
  const [menuOf, setMenuOf] = useState<string | null>(null); // the restaurant whose menu is open
  const own = (id: string) => newest.current.items.find((i) => i.dish_id === id && !i.added_by)?.quantity ?? 0;
  const [wanted, amounts] = useAmounts({
    saved: own,
    save: async (dish_id, quantity) => {
      const there = own(dish_id) > 0;
      if (there || quantity) setCart(await api<CartOutput>(there ? "PATCH" : "POST", "/api/cart", { dish_id, quantity }));
    },
    failed: async (error, _id, want) => {
      await api<CartOutput>("GET", "/api/cart").then(setCart, () => {});
      setPanelError(refusal(error, want));
    },
  });
  const cart = cartWithWanted(serverCart, wanted);
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const page = useRef<HTMLDivElement>(null), slot = useRef<HTMLButtonElement>(null), panel = useRef<HTMLElement>(null);
  useLidInSlot(page, slot, panel, box);
  const voice = useVoice({ modes: initial.voice, onHearing: setDraft, onSaid: (text) => send(text, true) });

  const kept = shelf.map((id) => orders[id]!);
  const active = kept.filter((o) => !isOver(o));

  // Live tracking: the server pushes each change of status, for every order on its way.
  const following = active.map((o) => o.order_id).join();
  useEffect(() => {
    if (!following) return;
    const source = new EventSource("/api/orders/stream");
    source.addEventListener("order", (e) => {
      const order = JSON.parse((e as MessageEvent<string>).data) as OrderOutput;
      setOrders((all) => ({ ...all, [order.order_id]: order }));
    });
    return () => source.close();
  }, [following]);

  const finished = kept.filter(isOver).map((o) => o.order_id).join();
  useEffect(() => {
    if (!finished) return;
    const timer = setTimeout(() => setShelf((s) => s.filter((id) => !finished.split(",").includes(id))), LINGER_MS);
    return () => clearTimeout(timer);
  }, [finished]);

  // Friends add dishes from their own phones. Not during a reply, which brings its own cart.
  const grouped = group !== null;
  useEffect(() => {
    if (!grouped || busy) return;
    let live = true, asking = false;
    const timer = setInterval(async () => {
      if (document.hidden || asking || !amounts.idle) return;
      const { version } = amounts;
      asking = true;
      const next = await api<GroupReply>("GET", "/api/group").catch(() => null);
      asking = false;
      if (next && live && version === amounts.version) showGroup(next); // else the user has changed the cart since
    }, 3000);
    return () => { live = false; clearInterval(timer); };
  }, [grouped, busy, amounts]);

  function showGroup(next: GroupReply) {
    setGroup(next.group);
    if (JSON.stringify(newest.current.items) !== JSON.stringify(next.cart.items)) setPending(null); // the preview showed the old cart
    setCart(next.cart);
  }

  // Follow the reply, unless the user has scrolled up to read something.
  useEffect(() => {
    if (box.current && atBottom.current) box.current.scrollTop = box.current.scrollHeight;
  }, [feed, busy]);

  function receive(e: GenieEvent) {
    if (e.type === "cart") {
      setCart(e.cart);
      setPicked(CART);
    }
    if (e.type === "pending") setPending(e.id);
    if (e.type === "order") {
      const { order } = e, id = order.order_id;
      setOrders((all) => ({ ...all, [id]: order }));
      setShelf((s) => (s.includes(id) || isOver(order) ? s : [id, ...s]));
      setPicked(id);
      // A new order took the cart with it.
      if (order.status === "PLACED" && !shelf.includes(id)) setCart({ ...newest.current, restaurant: null, items: [], item_count: 0, total: 0 });
    }
    setFeed((f) => addEvent(f, e));
  }

  function closePanel() {
    setPanelOpen(false);
    panel.current!.querySelector(".inside")!.scrollTo({ top: 0 }); // the lid has to be at the top to fit its place
  }

  /** A spoken message gets a spoken reply. */
  function readOut(e: GenieEvent) {
    if (e.type === "text") return voice.say(e.text);
    voice.flush();
    if (e.type === "preview") voice.say(`${billAloud(e.preview)}\n`);
    if (e.type === "error") voice.say(`${e.message}\n`);
  }

  /** Redraws everything from what the server has saved. */
  function show(state: PageState) {
    stored.current = state.stored;
    setFeed(state.events.reduce(addEvent, []));
    setPending(pendingIn(state.events));
    setCart(state.cart);
    setGroup(state.group);
    setOrders(byId(state.orders));
    setShelf(state.shelf);
    setPicked(CART);
    setIdeas(state);
  }

  async function send(text: string, spoken = false) {
    const message = text.trim().slice(0, MAX_MESSAGE);
    if (!message || busy) return;
    if (!spoken) voice.quiet();
    setBusy(true);
    atBottom.current = true;
    setDraft("");
    closePanel();
    receive({ type: "user", text: message });
    let said = "", heard = false, done = false;
    const take = (e: GenieEvent) => {
      heard = true;
      receive(e);
      if (e.type === "done") { done = true; stored.current = e.stored; }
      if (e.type === "text") said += e.text;
      if (spoken) readOut(e);
    };
    try {
      // Genie reads the cart from the server, so the last taps have to be there first.
      const refused = await amounts.settled();
      if (refused) {
        setDraft((d) => d || message);
        return take({ type: "error", message: "Your last changes to the dabba weren't saved, so I haven't done anything yet. Check your dabba, then send that again." });
      }
      const res = await fetch("/api/genie", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: message }) });
      const refusal = res.ok ? null : (await res.json().catch(() => null))?.error?.message;
      if (refusal) return take({ type: "error", message: refusal });
      if (!res.ok || !res.body) throw new Error("No reply");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = (rest + value).split("\n");
        rest = lines.pop()!;
        lines.filter(Boolean).forEach((line) => take(JSON.parse(line)));
      }
      if (!done) throw new Error("The reply was cut off");
      await api<GroupReply>("GET", "/api/group").then(showGroup, () => {}); // the reply is already here, so this can fail quietly
    } catch {
      setDropped(true);
      const { result, state } = await recover(stored.current, () => api<Check>("GET", "/api/genie"));
      setDropped(false);
      if (state && result !== "not_sent") {
        show(state);
        const reply = state.events.slice(state.events.findLastIndex((e) => e.type === "user") + 1);
        if (spoken && !heard) reply.forEach(readOut);
        said = reply.map((e) => (e.type === "text" ? e.text : "")).join("");
      }
      if (result !== "answered") take({ type: "error", message: DROPPED[result] });
      if (result === "not_sent") setDraft((d) => d || message);
    } finally {
      setBusy(false);
      if (spoken) voice.finish(/[?？]\s*$/.test(said));
      else input.current?.focus({ preventScroll: true });
    }
  }

  function step(dish_id: string, by: number, about?: Omit<Want, "quantity">) {
    setPanelError("");
    setPending(null); // the preview showed the old cart
    setPicked(CART);
    amounts.step(dish_id, by, MAX_QUANTITY, about);
  }

  function openMenu(restaurantId: string) {
    setPanelError("");
    setMenuOf(restaurantId);
  }

  const review = () => send(pending ? SAYS.yes : SAYS.preview);

  function addedByHand(next: CartOutput) {
    setCart(next);
    setPending(null); // the preview showed the old cart
    setPanelError("");
    setPicked(CART);
  }

  async function startOver() {
    voice.quiet();
    setBusy(true); // a message sent now would be wiped with the old chat
    try {
      const state = await amounts.inTurn(() => api<PageState>("DELETE", "/api/genie"));
      stored.current = state.stored;
      setFeed([]);
      setPending(null);
      setCart(state.cart);
      setGroup(state.group);
      setIdeas(state);
    } catch (e) {
      receive({ type: "error", message: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function saved(next: Profile) {
    setProfile(next);
    setPending(null);
    const state = await amounts.inTurn(() => api<PageState>("GET", "/api/genie"));
    setIdeas(state);
    setCart(state.cart);
  }

  const avoids = profile.allergens.map((a) => allergenName(a).toLowerCase());
  const limits = [DIET_NAMES[profile.diet], avoids.length && `no ${avoids.join(", ")}`, profile.budget && `around ${rupees(profile.budget)}`].filter(Boolean).join(", ");
  const thinking = busy && feed.at(-1)?.from === "user";
  // One dabba is on show: the one picked last, else the cart, else the newest order. The rest wait on the shelf.
  const shown = kept.find((o) => o.order_id === picked) ?? (cart.item_count ? undefined : active[0] ?? kept[0]);
  const waiting = kept.filter((o) => o !== shown);
  const filled = shown ? shown.items.reduce((n, i) => n + i.quantity, 0) : cart.item_count;
  const others = waiting.filter((o) => !isOver(o)).length + (shown && cart.item_count ? 1 : 0);

  const from = shown?.restaurant.name ?? cart.restaurant?.name;
  const headline = shown ? HEADLINE[shown.status] : cart.item_count ? `${cart.item_count} in your dabba` : "Your dabba is empty";
  const sum = shown || cart.item_count ? rupees((shown ?? cart).total) : "";

  return (
    <div className="genie app" ref={page}>
      <header>
        <p className="brand"><Lamp working={busy} />Twiggy Genie</p>
        <button className="limits" aria-label={`Your profile. ${profile.city}, ${limits}`} onClick={() => setProfileOpen(true)}>
          <i className="initial">{profile.name[0]!.toUpperCase()}</i><b>{profile.city}</b><span>{limits}</span>
        </button>
        {feed.length > 0 && <button className="quiet" onClick={startOver} disabled={busy}>New chat</button>}
      </header>

      <main>
        <div
          className="feed" ref={box} aria-live="polite" aria-busy={busy}
          onScroll={(e) => { const b = e.currentTarget; atBottom.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80; }}
        >
          {feed.length === 0 && (
            <div className="start">
              <h1>What are you craving?</h1>
              <p className="lead">
                Say it any way you like. {profile.diet === "nonveg" && !avoids.length && !profile.budget
                  ? "Tap your city above to add a diet, allergies or a budget."
                  : `Genie already knows your limits: ${limits.toLowerCase()}.`}
              </p>
              <div className="ideas">{ideas.map((i) => <button key={i.say} onClick={() => send(i.say)}>{i.label}</button>)}</div>
              <p className="moment">{moment.line}{moment.weather && <>. Weather by <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a></>}</p>
            </div>
          )}
          {feed.map((turn, i) => turn.from === "user" ? <p className="said" key={i}>{turn.text}</p> : (
            <div className="reply" key={i}>
              {turn.parts.map((part, n) => (
                <Piece key={n} part={part} live={busy && i === feed.length - 1} pending={pending} busy={busy} orders={orders} onReply={send} />
              ))}
              {!(busy && i === feed.length - 1) && <Choices parts={turn.parts} onOpen={openMenu} />}
            </div>
          ))}
          <Cooker on={busy}>{dropped ? "The connection dropped. Getting your reply" : thinking && "Genie is thinking"}</Cooker>
        </div>

        {draft.length > MAX_MESSAGE - 100 && <p className="left" role="status">{draft.length < MAX_MESSAGE ? `${MAX_MESSAGE - draft.length} characters left` : "That's the longest message Genie can read."}</p>}
        {voice.problem && <p className="left problem" role="alert">{voice.problem}</p>}
        {voice.mode !== "off" && (
          <div className="talk" role="status">
            {voice.mode === "speaking" ? <><span>Genie is talking</span><button className="stop" onClick={voice.quiet}>Stop</button></> : <>
              <span>{{ asking: "Waiting for the microphone", listening: "Listening", writing: "Writing it down" }[voice.mode]}</span>
              <button className="stop" onClick={() => { voice.quiet(); setDraft(""); }}>Cancel</button>
            </>}
          </div>
        )}
        {/* On phones the lid of the dabba is drawn over this button. */}
        <button
          className="lid-slot" ref={slot} aria-expanded={panelOpen} onClick={() => { input.current?.blur(); setPanelOpen(true); }}
          aria-label={[`Open your dabba. ${headline}`, from, sum, others > 0 && `${others} more`].filter(Boolean).join(", ")}
        />
        <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); send(draft); }}>
          <textarea
            ref={input} rows={1} value={draft} maxLength={MAX_MESSAGE} aria-label="Message Genie"
            placeholder={feed.length ? "Reply to Genie" : "Spicy, under ₹300"}
            onChange={(e) => { if (voice.mode !== "off") voice.quiet(); setDraft(e.target.value); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft); } }}
          />
          <button
            type="button" className={`round mic ${voice.mode === "listening" ? "on" : ""}`} disabled={busy || voice.mode === "asking" || voice.mode === "writing"}
            aria-label={voice.mode === "listening" ? "Done talking, send it" : "Talk to Genie"}
            onClick={() => { if (voice.mode === "listening") voice.send(); else { setDraft(""); void voice.listen(); } }}
          ><Mic /></button>
          <button className="primary round" disabled={busy || !draft.trim()} aria-label="Send"><Arrow /></button>
        </form>
      </main>

      <div className={`shade ${panelOpen ? "on" : ""}`} onClick={closePanel} />
      <aside className={`panel ${panelOpen ? "open" : ""}`} ref={panel} aria-label="Your dabba"><button className="close" onClick={closePanel}>Close</button><div className="inside">
        <h2>Your dabba</h2>
        {shown ? <p className="status" key={`${shown.order_id} ${shown.status}`} aria-live="polite">{HEADLINE[shown.status]}</p> : null}
        <p className="from">{shown ? `${shown.restaurant.name}, ${rupees(shown.total)}` : cart.restaurant ? <>From <button aria-label={`See the menu of ${cart.restaurant.name}`} onClick={() => openMenu(cart.restaurant!.restaurant_id)}>{cart.restaurant.name}</button></> : "Dishes you pick stack up here."}</p>
        <Dabba
          id={shown?.order_id ?? CART} city={profile.city} count={`${filled}`} stage={shown?.status ?? "open"} peek={!panelOpen} onLid={closePanel}
          label={<>
            <b>{headline}</b>
            <small>{from ? `${from}${others > 0 ? ` +${others}` : ""}` : "Dishes you pick stack up here"}</small>{sum && <strong>{sum}</strong>}
            {shown && shown.status !== "CANCELLED" && <Journey status={shown.status} />}
          </>}
        >
          {!shown && cart.items.map((item) => item.added_by ? (
            <Tier key={`${item.added_by} ${item.dish_id}`}><b>{item.name}</b><span className="price">{rupees(item.line_total)}</span><small>{item.quantity} for {item.added_by}</small></Tier>
          ) : (
            <Tier key={item.dish_id}>
              <b>{item.name}</b>
              <span className="price">{rupees(item.line_total)}</span>
              <span className="quantity">
                <button aria-label={`One less ${item.name}`} disabled={busy} onClick={() => step(item.dish_id, -1)}>−</button>
                {item.quantity}
                <button aria-label={`One more ${item.name}`} disabled={busy || item.quantity >= MAX_QUANTITY} onClick={() => step(item.dish_id, 1)}>+</button>
              </span>
            </Tier>
          ))}
          {shown?.items.map((i) => <Tier key={`${shown.order_id} ${i.added_by ?? ""} ${i.dish_id}`}><b>{i.quantity} × {i.name}</b>{i.added_by && <small>{i.added_by}</small>}</Tier>)}
          {filled === 0 && <div className="tier hollow">Empty for now</div>}
        </Dabba>
        {!shown && cart.item_count > 0 && <>
          <p className="sum"><span>Total</span><b>{rupees(cart.total)}</b></p>
          <p className="from">About {cart.eta_minutes} min away.{cart.over_budget && ` That's over your usual ${rupees(profile.budget!)}.`}</p>
          {panelError && <p className="problem" role="alert">{panelError}</p>}
          <button className="primary" disabled={busy} onClick={review}>{pending ? `Confirm ${rupees(cart.total)}` : "Review and order"}</button>
          <button className="outline" onClick={() => openMenu(cart.restaurant!.restaurant_id)}>Add more dishes</button>
        </>}
        {!shown && (cart.item_count > 0 || group) && <Friends group={group} busy={busy} inTurn={amounts.inTurn} onChange={showGroup} />}
        {shown && isOver(shown) && <button className="quiet away" onClick={() => setShelf((s) => s.filter((id) => id !== shown.order_id))}>Put it away</button>}
        {(waiting.length > 0 || (shown && cart.item_count > 0)) && (
          <section className="shelf" aria-label="Your other dabbas">
            <h3>Also on the shelf</h3>
            {shown && cart.item_count > 0 && (
              <button onClick={() => setPicked(CART)}><MiniDabba /><span><b>{cart.restaurant!.name}</b><small>Not ordered yet, {rupees(cart.total)}</small></span></button>
            )}
            {waiting.map((o) => (
              <button key={o.order_id} onClick={() => setPicked(o.order_id)}>
                <MiniDabba status={o.status} /><span><b>{o.restaurant.name}</b><small key={o.status}>{SHORT[o.status]}, {rupees(o.total)}</small></span>
              </button>
            ))}
          </section>
        )}
      </div></aside>

      {menuOf && (
        <MenuSheet
          key={menuOf} restaurantId={menuOf} cart={cart} grouped={group !== null} busy={busy} refused={panelError}
          inTurn={amounts.inTurn} onStep={(dish, by, restaurant) => step(dish.dish_id, by, { dish, restaurant })} onCart={addedByHand} onReview={() => send("Show me the order preview")} onClose={() => setMenuOf(null)}
        />
      )}
      {profileOpen && (
        <ProfileDialog
          profile={profile} busy={busy} onSaved={saved} onClose={() => setProfileOpen(false)}
          orders={Object.values(orders).sort((a, b) => b.timeline[0]!.at.localeCompare(a.timeline[0]!.at))}
          onOrder={(o) => setOrders((all) => ({ ...all, [o.order_id]: o }))}
          onReorder={(text) => { setProfileOpen(false); send(text); }}
        />
      )}
    </div>
  );
}

/** Some of the server's words for a refusal are meant for an assistant. */
function refusal({ code, message }: Error & { code?: string }, { dish }: { dish?: DishView }) {
  if (code === "CART_RESTAURANT_CONFLICT") return "Your friends are adding dishes from another restaurant. End the group order to order from here.";
  if (dish && (code === "ALLERGEN_CONFLICT" || code === "DIET_CONFLICT")) return `${dish.name} has something you asked Genie to leave out of this order.`;
  return message;
}

function Piece({ part, live, pending, busy, orders, onReply }: {
  part: Part; live: boolean; pending: string | null; busy: boolean; orders: Record<string, OrderOutput>; onReply: (text: string) => void;
}) {
  switch (part.kind) {
    case "text": return <p className="text">{part.text.split(/\*\*(.+?)(?:\*\*|$)/g).map((s, i) => (i % 2 ? <b key={i}>{s}</b> : s))}</p>;
    case "steps": return <Steps steps={part.steps} live={live} />;
    case "preview": return <Preview card={part.preview} live={part.id === pending} busy={busy} onReply={onReply} />;
    case "order": return orders[part.orderId] ? <Tracker order={orders[part.orderId]!} /> : null;
    case "error": return <p className="problem" role="alert">{part.message}</p>;
    case "menu": case "places": return null; // shown together below the reply
  }
}

/** Menus and restaurants Genie looked up. Once it has picked one, the others are a tap away. */
function Choices({ parts, onOpen }: { parts: Part[]; onOpen: (restaurantId: string) => void }) {
  const { chosen, menus, places } = choices(parts);
  const row = places.length > 0 && <Places places={places} onOpen={onOpen} />;
  return <>
    {menus.map((m) => <MenuPeek key={m.restaurant_id} menu={m} onOpen={onOpen} />)}
    {row && (chosen ? <details className="trace others"><summary>{places.length} other {places.length === 1 ? "place fits" : "places fit"} too</summary>{row}</details> : row)}
  </>;
}
