"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { GenieEvent } from "@/agent/events";
import type { PageState } from "@/agent/state";
import type { CartOutput, OrderOutput } from "@/core/schemas";
import { api, rupees } from "./api";
import { Arrow, Cooker, Lamp, MiniDabba } from "./art";
import { HEADLINE, isOver, Journey, Preview, SHORT, Steps, Tracker } from "./cards";
import { Dabba, Tier } from "./dabba";
import { addEvent, type Part } from "./feed";
import { allergenName, DIET_NAMES, ProfileFields, tasteFrom, tasteToProfile, type Profile } from "./profile-fields";

const pendingIn = (events: GenieEvent[]) => events.findLast((e) => e.type === "pending")?.id ?? null;
const CART = "cart";
/** A finished order stays on the shelf this long, unless it is put away first. */
const LINGER_MS = 5 * 60_000;
const byId = (orders: OrderOutput[]) => Object.fromEntries(orders.map((o) => [o.order_id, o]));

export function Genie({ initial }: { initial: PageState }) {
  const [profile, setProfile] = useState(initial.profile);
  const [feed, setFeed] = useState(() => initial.events.reduce(addEvent, []));
  const [cart, setCart] = useState(initial.cart);
  const [orders, setOrders] = useState(() => byId(initial.orders));
  const [shelf, setShelf] = useState(initial.shelf); // newest first
  const [picked, setPicked] = useState(CART);
  const [pending, setPending] = useState(() => pendingIn(initial.events));
  const [ideas, setIdeas] = useState(initial.ideas);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelError, setPanelError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const input = useRef<HTMLTextAreaElement>(null);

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
      if (order.status === "PLACED" && !shelf.includes(id)) setCart((c) => ({ ...c, restaurant: null, items: [], item_count: 0, total: 0 }));
    }
    setFeed((f) => addEvent(f, e));
  }

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    setBusy(true);
    atBottom.current = true;
    setDraft("");
    setPanelOpen(false);
    receive({ type: "user", text: message });
    try {
      const res = await fetch("/api/genie", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: message }) });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error?.message);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = (rest + value).split("\n");
        rest = lines.pop()!;
        lines.filter(Boolean).forEach((line) => receive(JSON.parse(line)));
      }
      setCart(await api<CartOutput>("GET", "/api/cart"));
    } catch (e) {
      receive({ type: "error", message: (e as Error).message || "The connection dropped. Check your dabba, then send that again." });
    } finally {
      setBusy(false);
      input.current?.focus({ preventScroll: true });
    }
  }

  async function setQuantity(dish_id: string, quantity: number) {
    setPanelError("");
    try {
      setCart(await api<CartOutput>("PATCH", "/api/cart", { dish_id, quantity }));
      setPending(null); // the preview showed the old cart
    } catch (e) {
      setPanelError((e as Error).message);
    }
  }

  async function startOver() {
    const state = await api<PageState>("DELETE", "/api/genie");
    setFeed([]);
    setPending(null);
    setCart(state.cart);
    setIdeas(state.ideas);
  }

  async function saved(next: Profile) {
    setProfile(next);
    setPending(null);
    const state = await api<PageState>("GET", "/api/genie");
    setIdeas(state.ideas);
    setCart(state.cart);
    dialog.current?.close();
  }

  const avoids = profile.allergens.map((a) => allergenName(a).toLowerCase());
  const limits = [DIET_NAMES[profile.diet], avoids.length && `no ${avoids.join(", ")}`, profile.budget && `around ${rupees(profile.budget)}`].filter(Boolean).join(", ");
  const thinking = busy && feed.at(-1)?.from === "user";
  // One dabba is on show: the one picked last, else the cart, else the newest order. The rest wait on the shelf.
  const shown = kept.find((o) => o.order_id === picked) ?? (cart.item_count ? undefined : active[0] ?? kept[0]);
  const waiting = kept.filter((o) => o !== shown);
  const filled = shown ? shown.items.reduce((n, i) => n + i.quantity, 0) : cart.item_count;
  const others = waiting.filter((o) => !isOver(o)).length + (shown && cart.item_count ? 1 : 0);

  return (
    <div className="genie app">
      <header>
        <p className="brand"><Lamp working={busy} />Twiggy Genie</p>
        <button className="limits" onClick={() => dialog.current?.showModal()}><b>{profile.city}</b><span>{limits}</span></button>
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
              <div className="ideas">{ideas.map((i) => <button key={i} onClick={() => send(i)}>{i}</button>)}</div>
            </div>
          )}
          {feed.map((turn, i) => turn.from === "user" ? <p className="said" key={i}>{turn.text}</p> : (
            <div className="reply" key={i}>
              {turn.parts.map((part, n) => (
                <Piece key={n} part={part} live={busy && i === feed.length - 1} pending={pending} busy={busy} orders={orders} onReply={send} />
              ))}
            </div>
          ))}
          <Cooker on={busy}>{thinking && "Genie is thinking"}</Cooker>
        </div>

        <button className="dabba-bar" aria-expanded={panelOpen} onClick={() => setPanelOpen(true)}>
          <MiniDabba status={shown?.status} />
          <span>
            <b key={shown?.status}>{shown ? HEADLINE[shown.status] : cart.item_count ? `${cart.item_count} in your dabba` : "Your dabba is empty"}</b>
            {(shown || cart.restaurant) && <small>{(shown ?? cart).restaurant!.name}{others > 0 && ` and ${others} more`}</small>}
          </span>
          {!shown && cart.item_count > 0 && <strong>{rupees(cart.total)}</strong>}
          {shown && shown.status !== "CANCELLED" && <Journey status={shown.status} />}
        </button>

        <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); send(draft); }}>
          <textarea
            ref={input} rows={1} value={draft} maxLength={1000} aria-label="Message Genie"
            placeholder={feed.length ? "Reply to Genie" : "Something spicy under ₹300, no peanuts"}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft); } }}
          />
          <button className="primary round" disabled={busy || !draft.trim()} aria-label="Send"><Arrow /></button>
        </form>
      </main>

      {panelOpen && <button className="shade" aria-label="Close your dabba" onClick={() => setPanelOpen(false)} />}
      <aside className={`panel ${panelOpen ? "open" : ""}`} aria-label="Your dabba">
        <button className="close" onClick={() => setPanelOpen(false)}>Close</button>
        <h2>Your dabba</h2>
        {shown ? <p className="status" key={`${shown.order_id} ${shown.status}`} aria-live="polite">{HEADLINE[shown.status]}</p> : null}
        <p className="from">{shown ? `${shown.restaurant.name}, ${rupees(shown.total)}` : cart.restaurant ? `From ${cart.restaurant.name}` : "Dishes you pick stack up here."}</p>
        <Dabba id={shown?.order_id ?? CART} city={profile.city} count={`${filled}`} stage={shown?.status ?? "open"}>
          {!shown && cart.items.map((item) => (
            <Tier key={item.dish_id}>
              <b>{item.name}</b>
              <span className="price">{rupees(item.line_total)}</span>
              <span className="quantity">
                <button aria-label={`One less ${item.name}`} disabled={busy} onClick={() => setQuantity(item.dish_id, item.quantity - 1)}>−</button>
                {item.quantity}
                <button aria-label={`One more ${item.name}`} disabled={busy} onClick={() => setQuantity(item.dish_id, item.quantity + 1)}>+</button>
              </span>
            </Tier>
          ))}
          {shown?.items.map((i) => <Tier key={`${shown.order_id} ${i.dish_id}`}><b>{i.quantity} × {i.name}</b></Tier>)}
          {filled === 0 && <div className="tier hollow">Empty for now</div>}
        </Dabba>
        {!shown && cart.item_count > 0 && <>
          <p className="sum"><span>Total</span><b>{rupees(cart.total)}</b></p>
          <p className="from">About {cart.eta_minutes} min away.{cart.over_budget && ` That's over your usual ${rupees(profile.budget!)}.`}</p>
          {panelError && <p className="problem" role="alert">{panelError}</p>}
          <button className="primary" disabled={busy} onClick={() => send(pending ? "Yes, place the order" : "Show me the order preview")}>{pending ? `Confirm ${rupees(cart.total)}` : "Review and order"}</button>
        </>}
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
      </aside>

      <ProfileDialog ref={dialog} profile={profile} onSaved={saved} />
    </div>
  );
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
  }
}

function ProfileDialog({ ref, profile, onSaved }: { ref: React.RefObject<HTMLDialogElement | null>; profile: Profile; onSaved: (p: Profile) => Promise<void> }) {
  const [taste, setTaste] = useState(tasteFrom(profile));
  const [address, setAddress] = useState(profile.address);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError("");
    try {
      // A new city starts from its centre unless the address was changed as well.
      const next = await api<Profile>("PATCH", "/api/me", { ...tasteToProfile(taste), ...(address.trim() !== profile.address ? { address } : {}) });
      setAddress(next.address);
      setTaste(tasteFrom(next));
      await onSaved(next);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }
  async function logout() {
    await api("POST", "/api/auth/logout");
    window.location.reload();
  }

  return (
    <dialog ref={ref} aria-label="Your profile" onClick={(e) => e.target === e.currentTarget && ref.current?.close()}>
      <form onSubmit={save}>
        <h2>Your limits</h2>
        <p className="hint">Diet and allergies are never bent. Going over your budget takes a second yes.</p>
        <ProfileFields value={taste} onChange={setTaste} />
        <label className="field">Delivery address<input value={address} minLength={3} maxLength={300} required onChange={(e) => setAddress(e.target.value)} /></label>
        {error && <p className="problem" role="alert">{error}</p>}
        <div className="actions">
          <button className="primary" disabled={saving}>{saving ? "Saving…" : "Save changes"}</button>
          <button type="button" className="quiet" onClick={() => ref.current?.close()}>Close</button>
          <button type="button" className="quiet leave" onClick={logout}>Log out</button>
        </div>
        {!profile.email && <p className="hint">You're a guest. If you log out, this chat and its orders can't be opened again.</p>}
      </form>
    </dialog>
  );
}
