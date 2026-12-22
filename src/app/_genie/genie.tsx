"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { GenieEvent } from "@/agent/events";
import type { PageState } from "@/agent/state";
import type { CartOutput, OrderOutput } from "@/core/schemas";
import { api, rupees } from "./api";
import { Arrow, Lamp } from "./art";
import { HEADLINE, isOver, Preview, Steps, Tracker } from "./cards";
import { Dabba, Tier } from "./dabba";
import { addEvent, type Part } from "./feed";
import { allergenName, DIET_NAMES, ProfileFields, tasteFrom, tasteToProfile, type Profile } from "./profile-fields";

const pendingIn = (events: GenieEvent[]) => events.findLast((e) => e.type === "pending")?.id ?? null;
const byId = (orders: OrderOutput[]) => Object.fromEntries(orders.map((o) => [o.order_id, o]));

export function Genie({ initial }: { initial: PageState }) {
  const [profile, setProfile] = useState(initial.profile);
  const [feed, setFeed] = useState(() => initial.events.reduce(addEvent, []));
  const [cart, setCart] = useState(initial.cart);
  const [orders, setOrders] = useState(() => byId(initial.orders));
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

  const active = Object.values(orders).find((o) => !isOver(o));

  // Live tracking: the server pushes each change of status.
  const activeId = active?.order_id;
  useEffect(() => {
    if (!activeId) return;
    const source = new EventSource(`/api/orders/${activeId}/stream`);
    source.addEventListener("order", (e) => {
      const order = JSON.parse((e as MessageEvent<string>).data) as OrderOutput;
      setOrders((all) => ({ ...all, [order.order_id]: order }));
      if (isOver(order)) source.close();
    });
    return () => source.close();
  }, [activeId]);

  // Follow the reply, unless the user has scrolled up to read something.
  useEffect(() => {
    if (box.current && atBottom.current) box.current.scrollTop = box.current.scrollHeight;
  }, [feed]);

  function receive(e: GenieEvent) {
    if (e.type === "cart") setCart(e.cart);
    if (e.type === "pending") setPending(e.id);
    if (e.type === "order") setOrders((all) => ({ ...all, [e.order.order_id]: e.order }));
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
  // The dabba shows the cart, or the order on its way when the cart is empty.
  const shipped = cart.item_count ? undefined : active;
  const filled = shipped ? shipped.items.reduce((n, i) => n + i.quantity, 0) : cart.item_count;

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
          {thinking && <div className="reply"><p className="thinking"><Lamp working />Genie is thinking</p></div>}
        </div>

        <button className="dabba-bar" aria-expanded={panelOpen} onClick={() => setPanelOpen(true)}>
          <span>{cart.item_count ? `${cart.item_count} in your dabba` : active ? HEADLINE[active.status] : "Your dabba is empty"}</span>
          <b>{cart.item_count > 0 && rupees(cart.total)}</b>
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
        <p className="from">{cart.restaurant ? `From ${cart.restaurant.name}` : active ? HEADLINE[active.status] : "Dishes you pick stack up here."}</p>
        <Dabba city={profile.city} count={`${filled}`} sealed={shipped !== undefined} moving={shipped?.status === "OUT_FOR_DELIVERY"}>
          {cart.items.map((item) => (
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
          {shipped?.items.map((i) => <Tier key={i.dish_id}><b>{i.quantity} × {i.name}</b></Tier>)}
          {filled === 0 && <div className="tier hollow">Empty for now</div>}
        </Dabba>
        {cart.item_count > 0 && <>
          <p className="sum"><span>Total</span><b>{rupees(cart.total)}</b></p>
          <p className="from">About {cart.eta_minutes} min away.{cart.over_budget && ` That's over your usual ${rupees(profile.budget!)}.`}</p>
          {panelError && <p className="problem" role="alert">{panelError}</p>}
          <button className="primary" disabled={busy} onClick={() => send(pending ? "Yes, place the order" : "Show me the order preview")}>{pending ? `Confirm ${rupees(cart.total)}` : "Review and order"}</button>
        </>}
      </aside>

      <ProfileDialog ref={dialog} profile={profile} onSaved={saved} />
    </div>
  );
}

function Piece({ part, live, pending, busy, orders, onReply }: {
  part: Part; live: boolean; pending: string | null; busy: boolean; orders: Record<string, OrderOutput>; onReply: (text: string) => void;
}) {
  switch (part.kind) {
    case "text": return <p className="text">{part.text.split(/\*\*(.+?)\*\*/g).map((s, i) => (i % 2 ? <b key={i}>{s}</b> : s))}</p>;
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
