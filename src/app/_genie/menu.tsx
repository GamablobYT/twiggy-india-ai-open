import { useEffect, useRef, useState } from "react";
import type { MenuCard, PlaceCard } from "@/agent/events";
import { MAX_QUANTITY } from "@/core/rules";
import type { CartOutput, DishView, MenuOutput } from "@/core/schemas";
import { api, rupees } from "./api";
import { allergenName } from "./profile-fields";

export type MenuDish = DishView & { safe_for_user: boolean };

const Mark = ({ type }: { type: DishView["veg_type"] }) => (
  <span className={`mark ${type}`} role="img" aria-label={{ veg: "Vegetarian", egg: "Has egg", nonveg: "Not vegetarian" }[type]} />
);

/** A menu to pick from: what this person can eat, then the names of what they can't. */
export function MenuList({ dishes, amount, off, most, canAdd = true, empty, onSet }: {
  dishes: MenuDish[]; amount: (dishId: string) => number; off: boolean; most: number; canAdd?: boolean; empty: string;
  onSet: (dish: MenuDish, quantity: number) => void;
}) {
  // One menu can have the same dish in several sizes, so those go together.
  const safe = dishes.filter((d) => d.safe_for_user).sort((a, b) => a.name.localeCompare(b.name) || a.price - b.price), unsafe = dishes.filter((d) => !d.safe_for_user);
  return <>
    {safe.length === 0 && <p>{empty}</p>}
    <ul className="menu">
      {safe.map((d) => {
        const n = amount(d.dish_id);
        return (
          <li key={d.dish_id}>
            <Mark type={d.veg_type} />
            <p><b>{d.name}</b><small>{[`Spice ${d.spice_level} of 5`, d.allergens.length && `contains ${d.allergens.map((a) => allergenName(a).toLowerCase()).join(", ")}`].filter(Boolean).join(", ")}</small></p>
            <span className="price">{rupees(d.price)}</span>
            {!canAdd ? null : n ? (
              <span className="quantity">
                <button disabled={off} aria-label={`One less ${d.name}`} onClick={() => onSet(d, n - 1)}>−</button>
                {n}
                <button disabled={off || n >= most} aria-label={`One more ${d.name}`} onClick={() => onSet(d, n + 1)}>+</button>
              </span>
            ) : <button className="outline" disabled={off} aria-label={`Add ${d.name}`} onClick={() => onSet(d, 1)}>Add</button>}
          </li>
        );
      })}
    </ul>
    {unsafe.length > 0 && <details className="trace"><summary>{unsafe.length} {unsafe.length === 1 ? "dish doesn't" : "dishes don't"} fit your limits</summary><p>{unsafe.map((d) => d.name).join(", ")}</p></details>}
  </>;
}

/** Restaurants from a search. Tapping one opens its menu. */
export function Places({ places, onOpen }: { places: PlaceCard[]; onOpen: (restaurantId: string) => void }) {
  return (
    <ul className="places">
      {places.map((p) => (
        <li key={p.restaurant_id}>
          <button onClick={() => onOpen(p.restaurant_id)} aria-label={`${p.name}, ${p.cuisine}, rated ${p.rating}, ${p.eta_minutes} minutes away. See the menu`}>
            <b>{p.name}</b>
            <small>{p.cuisine}, rated {p.rating}</small>
            <span className="dish"><Mark type={p.dish.veg_type} /><span>{p.dish.name}</span></span>
            <small>{rupees(p.dish.price)}, about {p.eta_minutes} min</small>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A menu Genie looked up, short enough for the chat. */
export function MenuPeek({ menu, onOpen }: { menu: MenuCard; onOpen: (restaurantId: string) => void }) {
  return (
    <section className="peek" aria-label={`Menu of ${menu.name}`}>
      <h3>{menu.name}</h3>
      <p className="where">{menu.cuisine}, rated {menu.rating}{!menu.is_open && ". Closed right now"}</p>
      <ul>{menu.best.map((d) => <li key={d.name}><Mark type={d.veg_type} /><span>{d.name}</span><span className="price">{rupees(d.price)}</span></li>)}</ul>
      <button className="outline" onClick={() => onOpen(menu.restaurant_id)}>{menu.safe ? `See all ${menu.safe} dishes for you` : "See the menu"}</button>
    </section>
  );
}

/** The whole menu, to add from by hand. The server checks each dish exactly as it does for Genie. */
export function MenuSheet({ restaurantId, cart, grouped, busy, onCart, onReview, onClose }: {
  restaurantId: string; cart: CartOutput; grouped: boolean; busy: boolean;
  onCart: (cart: CartOutput) => void; onReview: () => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [menu, setMenu] = useState<MenuOutput | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  /** A dish from here, while the dabba holds another restaurant's food. */
  const [instead, setInstead] = useState<MenuDish | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
    api<MenuOutput>("GET", `/api/restaurants/${restaurantId}/menu`).then(setMenu, (e) => setProblem(e.message));
  }, [restaurantId]);

  const amount = (id: string) => cart.items.find((i) => i.dish_id === id && !i.added_by)?.quantity ?? 0;
  const theirs = cart.restaurant?.name ?? "another restaurant";

  async function set(dish: MenuDish, quantity: number, replace = false) {
    setSaving(true);
    setProblem("");
    setInstead(null);
    try {
      onCart(amount(dish.dish_id) && !replace
        ? await api<CartOutput>("PATCH", "/api/cart", { dish_id: dish.dish_id, quantity })
        : await api<CartOutput>("POST", "/api/cart", { dish_id: dish.dish_id, quantity, ...(replace && { replace_cart: true }) }));
    } catch (e) {
      const { code, message } = e as Error & { code?: string };
      // The server's words for these are meant for an assistant.
      if (code === "CART_RESTAURANT_CONFLICT" && !grouped && !replace) setInstead(dish);
      else if (code === "CART_RESTAURANT_CONFLICT") setProblem("Your friends are adding dishes from another restaurant. End the group order to order from here.");
      else if (code === "ALLERGEN_CONFLICT" || code === "DIET_CONFLICT") setProblem(`${dish.name} has something you asked Genie to leave out of this order.`);
      else setProblem(message);
    } finally {
      setSaving(false);
    }
  }

  const r = menu?.restaurant, off = saving || busy;
  return (
    <dialog ref={dialog} className="menu-sheet" aria-label={r ? `Menu of ${r.name}` : "Menu"} onClose={onClose} onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}>
      <header>
        <h2>{r?.name ?? "Menu"}{r && <small>{r.cuisine}, rated {r.rating}, {r.distance_km} km away</small>}</h2>
        <button className="quiet" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <div className="body">
        {r && !r.is_open && <p className="problem">{r.name} is closed right now, so you can look but not order.</p>}
        {menu ? <MenuList dishes={menu.dishes} amount={amount} off={off} most={MAX_QUANTITY} canAdd={r!.is_open} empty="Nothing on this menu fits your limits." onSet={(d, n) => set(d, n)} />
          : !problem && <p>Fetching the menu…</p>}
      </div>
      {(problem || instead || cart.item_count > 0) && (
        <footer>
          {problem && <p className="problem" role="alert">{problem}</p>}
          {instead ? <>
            <p role="alert">Your dabba has food from {theirs}, and one order is from one restaurant.</p>
            <button className="primary" disabled={off} onClick={() => set(instead, 1, true)}>Empty it and add this</button>
            <button className="quiet" disabled={off} onClick={() => setInstead(null)}>Keep {theirs}</button>
          </> : cart.item_count > 0 && <>
            <p><b>{cart.item_count} in your dabba, {rupees(cart.total)}</b>{cart.restaurant && cart.restaurant.restaurant_id !== restaurantId && <small>From {theirs}</small>}</p>
            <button className="primary" disabled={off} onClick={() => { dialog.current?.close(); onReview(); }}>Review and order</button>
          </>}
        </footer>
      )}
    </dialog>
  );
}
