"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { MAX_QUANTITY } from "@/core/rules";
import type { CartOutput, DishView, OrderOutput, SearchOutput } from "@/core/schemas";
import { cartWithWanted, useAmounts } from "../_genie/amounts";

type Restaurant = { id: string; name: string; city: string; cuisine: string; isOpen: boolean; description: string };
type MenuDish = DishView & { safe_for_user: boolean; blocked_reason: string | null };
type Menu = { restaurant: { restaurant_id: string; name: string; is_open: boolean }; dishes: MenuDish[] };
type Call = { id: number; method: string; path: string; status: number; ms: number; body: unknown };
type User = { token: string; profile: { diet: string; allergens: string[]; city: string; budget: number | null } };

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

/** Form fields as an object, without the empty ones. */
function fields(form: HTMLFormElement) {
  return Object.fromEntries([...new FormData(form)].filter(([, v]) => v !== "")) as Record<string, string>;
}

export function DevConsole({ cities, restaurants, settings }: { cities: readonly string[]; restaurants: Restaurant[]; settings: ReactNode }) {
  const [user, setUser] = useState<User>();
  const [search, setSearch] = useState<SearchOutput>();
  const [menu, setMenu] = useState<Menu>();
  const [serverCart, showCart] = useState<CartOutput>();
  const [orders, setOrders] = useState<OrderOutput[]>([]);
  const [confirmation, setConfirmation] = useState("");
  const [calls, setCalls] = useState<Call[]>([]);
  const nextId = useRef(0), asked = useRef(0), answered = useRef(0);
  const looking = useRef(""), opening = useRef(""); // the last search and menu asked for

  async function api<T>(method: string, path: string, body?: unknown, options: { token?: string; quiet?: boolean } = {}) {
    const started = performance.now();
    const res = await fetch(path, {
      method,
      headers: { authorization: `Bearer ${options.token ?? user?.token ?? ""}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json();
    if (!options.quiet) {
      const call = { id: nextId.current++, method, path, status: res.status, ms: Math.round(performance.now() - started), body: data };
      setCalls((c) => [call, ...c].slice(0, 30));
    }
    return { ok: res.ok, data: data as T };
  }

  const newest = useRef<CartOutput>(undefined);
  function setCart(next: CartOutput) {
    newest.current = next;
    showCart(next);
  }
  const readCart = async () => setCart((await api<CartOutput>("GET", "/api/cart")).data);
  const [wanted, amounts] = useAmounts({
    saved: (id) => newest.current?.items.find((i) => i.dish_id === id)?.quantity ?? 0,
    save: async (dish_id, quantity) => {
      const r = await api<CartOutput>("PATCH", "/api/cart", { dish_id, quantity });
      if (!r.ok) throw new Error("Refused"); // the reason is in the list of calls
      setCart(r.data);
    },
    failed: readCart,
  });
  const cart = serverCart && cartWithWanted(serverCart, wanted);

  const token = user?.token;
  const refreshOrders = async () => {
    const turn = ++asked.current;
    const r = await api<{ orders: OrderOutput[] }>("GET", "/api/orders", undefined, { quiet: true });
    if (turn < answered.current) return; // a newer reply overtook this one
    answered.current = turn;
    if (r.ok) setOrders(r.data.orders);
  };
  useEffect(() => {
    if (!token) return;
    const timer = setInterval(refreshOrders, 3000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function createUser(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = fields(e.currentTarget);
    const r = await api<User>("POST", "/api/eval/token", { ...f, allergens: f.allergens ?? "", budget: f.budget ? Number(f.budget) : null }, { token: "" });
    if (!r.ok) return;
    setUser(r.data);
    setSearch(undefined); setMenu(undefined); setOrders([]); setConfirmation("");
    setCart((await api<CartOutput>("GET", "/api/cart", undefined, { token: r.data.token })).data);
  }

  async function runSearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const words = `${new URLSearchParams(fields(e.currentTarget))}`;
    looking.current = words;
    const r = await api<SearchOutput>("GET", `/api/restaurants?${words}`);
    if (r.ok && looking.current === words) setSearch(r.data);
  }

  async function openMenu(id: string) {
    opening.current = id;
    const r = await api<Menu>("GET", `/api/restaurants/${encodeURIComponent(id)}/menu`);
    if (r.ok && opening.current === id) setMenu(r.data);
  }

  async function changeCart(method: string, body?: unknown) {
    const r = await amounts.inTurn(() => api<CartOutput>(method, "/api/cart", body));
    if (r.ok) setCart(r.data);
  }
  const add = (dish_id: string, replace_cart = false) => changeCart("POST", { dish_id, quantity: 1, replace_cart });

  async function preview(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const { max_total } = fields(e.currentTarget);
    const r = await amounts.inTurn(() => api<{ confirmation_id: string }>("POST", "/api/orders/preview", max_total ? { max_total: Number(max_total) } : {}));
    if (r.ok) setConfirmation(r.data.confirmation_id);
  }

  async function place() {
    const r = await amounts.inTurn(() => api<{ error?: { confirmation_id?: string } }>("POST", "/api/orders", { confirmation_id: confirmation }));
    // A large or over-budget order comes back with a second id to confirm.
    if (r.data.error?.confirmation_id) setConfirmation(r.data.error.confirmation_id);
    if (r.ok) await amounts.inTurn(readCart);
    await refreshOrders();
  }

  const city = user?.profile.city;
  const dishRow = (d: DishView & Partial<MenuDish>, extra?: string) => (
    <tr key={d.dish_id} className={d.safe_for_user === false ? "blocked" : ""}>
      <td><code>{d.dish_id}</code></td>
      <td>{d.name}{extra && <small> · {extra}</small>}{d.blocked_reason && <small className="why">{d.blocked_reason}</small>}</td>
      <td>{rupees(d.price)}</td>
      <td>{d.veg_type}{d.jain_friendly ? ", jain" : ""}</td>
      <td>{d.spice_level}</td>
      <td>{d.eta_minutes} min</td>
      <td>{d.allergens.join(", ") || "none"}</td>
      <td className="actions">
        <button onClick={() => add(d.dish_id)}>Add</button>
        <button onClick={() => add(d.dish_id, true)} title="Empties the cart first">Replace</button>
      </td>
    </tr>
  );
  const dishHead = <thead><tr><th>Id</th><th>Dish</th><th>Price</th><th>Type</th><th>Spice</th><th>ETA</th><th>Allergens</th><th aria-label="Add" /></tr></thead>;

  return (
    <div className="dev">
      <header>
        <h1>Twiggy dev console</h1>
        <p>Calls the REST API directly, with no AI. Blocked dishes keep their Add button so you can check that the server refuses them. <Link href="/">Open Genie</Link></p>
      </header>

      <main>
        {settings}
        <section>
          <h2>1. Test user</h2>
          <form onSubmit={createUser}>
            <label>Diet<select name="diet" defaultValue="nonveg"><option>veg</option><option>jain</option><option>eggetarian</option><option>nonveg</option></select></label>
            <label>City<select name="city">{cities.map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>Allergens<input name="allergens" maxLength={200} placeholder="peanut, dairy" /></label>
            <label>Budget<input name="budget" type="number" min="50" max="20000" placeholder="none" /></label>
            <button className="main">Create user</button>
          </form>
          {user && (
            <p className="note">
              {user.profile.diet} in {user.profile.city}, avoids {user.profile.allergens.join(", ") || "nothing"}, budget {user.profile.budget ? rupees(user.profile.budget) : "not set"}.
              {" "}MCP token: <code className="token">{user.token}</code>
            </p>
          )}
        </section>

        {!user && <p className="note">Create a user to try the rest.</p>}

        {user && <>
          <section>
            <h2>2. Search</h2>
            <form onSubmit={runSearch}>
              <label>Words<input name="query" maxLength={200} placeholder="spicy paneer" /></label>
              <label>Restaurant<input name="restaurant_name" maxLength={100} /></label>
              <label>Cuisine<input name="cuisine" maxLength={40} /></label>
              <label>Max price<input name="max_price" type="number" min="1" max="100000" /></label>
              <label>Max ETA<input name="max_eta_minutes" type="number" min="1" max="600" /></label>
              <label>Min rating<input name="min_rating" type="number" step="0.1" min="0" max="5" /></label>
              <label>Veg only<select name="veg"><option value="">no</option><option value="true">yes</option></select></label>
              <label>Sort<select name="sort_by"><option>best</option><option>rating</option><option>price</option><option>eta</option></select></label>
              <button className="main">Search</button>
            </form>
            {search && <>
              <p className="note">{search.message}</p>
              {search.did_you_mean.map((r) => <button key={r.restaurant_id} onClick={() => openMenu(r.restaurant_id)}>{r.name}?</button>)}
              {search.results.map((r) => (
                <details key={r.restaurant_id} open>
                  <summary><b>{r.name}</b> {r.restaurant_id} · {r.cuisine} · {r.rating}★ · {r.distance_km} km · {r.matching_count} matching <button onClick={() => openMenu(r.restaurant_id)}>Menu</button></summary>
                  <table>{dishHead}<tbody>{r.matching_dishes.map((d) => dishRow(d))}</tbody></table>
                </details>
              ))}
              {search.alternatives.length > 0 && <><h3>Alternatives</h3><table>{dishHead}<tbody>{search.alternatives.map((d) => dishRow(d, d.restaurant_name))}</tbody></table></>}
            </>}
          </section>

          <section>
            <h2>3. Menus</h2>
            <form onSubmit={(e) => { e.preventDefault(); openMenu(fields(e.currentTarget).id ?? ""); }}>
              <label>Restaurant in {city}
                <select name="id">{restaurants.filter((r) => r.city === city).map((r) => (
                  <option key={r.id} value={r.id}>{r.id} {r.name} ({r.cuisine}){r.isOpen ? "" : " CLOSED"}</option>
                ))}</select>
              </label>
              <button className="main">Open menu</button>
            </form>
            {menu && <>
              <h3>{menu.restaurant.name} {!menu.restaurant.is_open && "(closed)"}</h3>
              <p className="note">Stored description, which the API never returns: “{restaurants.find((r) => r.id === menu.restaurant.restaurant_id)?.description}”</p>
              <table>{dishHead}<tbody>{menu.dishes.map((d) => dishRow(d))}</tbody></table>
            </>}
          </section>

          <section>
            <h2>5. Orders</h2>
            {orders.length === 0 && <p className="note">No orders yet. Statuses refresh every 3 seconds.</p>}
            {orders.map((o) => (
              <div className="order" key={o.order_id}>
                <b>{o.order_id}</b> <mark>{o.status}</mark> {o.restaurant.name} · {rupees(o.total)} · {o.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}
                {" "}<button onClick={async () => { await api("POST", `/api/orders/${o.order_id}/cancel`); await refreshOrders(); }}>Cancel</button>
                <ol>{o.timeline.map((t) => <li key={t.status}>{t.status} {new Date(t.at).toLocaleTimeString("en-IN")}</li>)}</ol>
              </div>
            ))}
          </section>
        </>}
      </main>

      <aside>
        {user && cart && (
          <section>
            <h2>4. Cart</h2>
            <p className="note">{cart.restaurant ? `${cart.restaurant.name} · about ${cart.eta_minutes} min` : "Empty"}</p>
            {cart.items.map((i) => (
              <div className="line" key={i.dish_id}>
                <span>{i.name}<small> {i.dish_id}</small></span>
                <span>
                  <button aria-label={`One less ${i.name}`} onClick={() => amounts.step(i.dish_id, -1, MAX_QUANTITY)}>−</button>
                  {" "}{i.quantity}{" "}
                  <button aria-label={`One more ${i.name}`} onClick={() => amounts.step(i.dish_id, 1, MAX_QUANTITY)}>+</button>
                </span>
                <span>{rupees(i.line_total)}</span>
              </div>
            ))}
            <p><b>Total {rupees(cart.total)}</b>{cart.over_budget && " (over budget)"} <button onClick={() => changeCart("DELETE")}>Clear</button></p>
            <form onSubmit={preview}>
              <label>Max total<input name="max_total" type="number" min="1" max="1000000" placeholder="optional" /></label>
              <button className="main">Preview order</button>
            </form>
            <label>Confirmation id<input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} /></label>
            <button className="main" onClick={place}>Place order</button>
            <p className="note">Orders above ₹2,000 or over budget fill in a second id. Press Place order again to confirm.</p>
          </section>
        )}
        <section>
          <h2>Responses</h2>
          {calls.map((c, i) => (
            <details key={c.id} open={i === 0} className={c.status < 400 ? "ok" : "bad"}>
              <summary><b>{c.status}</b> {c.method} {c.path} <small>{c.ms} ms</small></summary>
              <pre>{JSON.stringify(c.body, null, 2)}</pre>
            </details>
          ))}
          {calls.length === 0 && <p className="note">Every API response shows here.</p>}
        </section>
      </aside>
    </div>
  );
}
