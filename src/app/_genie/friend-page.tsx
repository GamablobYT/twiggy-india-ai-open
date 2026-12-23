"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { GroupView } from "@/core/group";
import { checkFriendName } from "@/core/rules";
import type { DishView } from "@/core/schemas";
import { api, rupees } from "./api";
import { Lamp } from "./art";
import { HEADLINE } from "./cards";
import { Dabba, Tier } from "./dabba";
import { Field } from "./field";
import { allergenName, DietFields, DIET_NAMES, tasteFrom, tasteToProfile } from "./profile-fields";

type MenuDish = DishView & { safe_for_user: boolean };
const CHECK_MS = 3000, MOST = 10;

/** What a friend sees when they open the link of a group order. They need no account. */
export function FriendPage({ initial }: { initial: GroupView }) {
  const [view, setView] = useState(initial);
  const [menu, setMenu] = useState<MenuDish[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const { code, me, status, order } = view;
  const path = `/api/g/${code}`, open = status === "open", joined = me?.id;
  const host = view.host ?? "Your friend";

  useEffect(() => {
    if (joined && open) api<MenuDish[]>("GET", `${path}/menu`).then(setMenu, (e) => setProblem(e.message));
  }, [joined, open, path]);

  // Others add dishes too, and the host may close or place the order at any time.
  const busy = useRef(false);
  const over = status === "ended" || order?.status === "DELIVERED" || order?.status === "CANCELLED";
  useEffect(() => {
    if (over) return;
    const timer = setInterval(async () => {
      if (document.hidden || busy.current) return;
      const next = await api<GroupView>("GET", path).catch(() => null);
      if (next && !busy.current) setView(next);
    }, CHECK_MS);
    return () => clearInterval(timer);
  }, [over, path]);

  async function run(work: () => Promise<GroupView>) {
    busy.current = true;
    setSaving(true);
    setProblem("");
    try {
      setView(await work());
    } catch (e) {
      setProblem((e as Error).message);
      setView(await api<GroupView>("GET", path).catch(() => view));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  const mine = view.people.find((p) => p.id === joined), others = view.people.filter((p) => p.id !== joined);
  const count = mine?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
  const done = mine?.done ?? false, choosing = open && Boolean(me) && !done;
  const amount = (id: string) => mine?.items.find((i) => i.dish_id === id)?.quantity ?? 0;
  const set = (dish_id: string, quantity: number) => run(() => api<GroupView>("PATCH", path, { dish_id, quantity }));
  const finish = (done: boolean) => run(() => api<GroupView>("PATCH", path, { done }));

  const title = order ? HEADLINE[order.status]! : status === "ended" ? "This group order is over" : status === "locked" ? `${host} has closed this order` : done ? `All set, ${me!.name}` : me ? `What would you like, ${me.name}?` : `${host} is ordering from ${view.restaurant.name}`;
  const lead = order ? (order.status === "CANCELLED" ? `${host} cancelled it.` : `${view.restaurant.name}, about ${order.eta_minutes} min in all.`)
    : status === "ended" ? `Ask ${host} for a new link if you're still hungry.`
    : status === "locked" ? (count ? "Your dishes are in. It's about to be ordered." : "It can't take new dishes now.")
    : done ? `${count ? "Your dishes are in." : "You're not having anything."} ${host} places the order, and until then you can still change your mind.`
    : me ? `${view.restaurant.name}. ${[DIET_NAMES[me.diet], ...me.allergens.map((a) => `no ${allergenName(a).toLowerCase()}`)].join(", ")}.`
    : "Add your own dishes to the order. You only see what you can eat.";

  // One menu can have the same dish in several sizes, so those go together.
  const safe = menu?.filter((d) => d.safe_for_user).sort((a, b) => a.name.localeCompare(b.name) || a.price - b.price) ?? [], unsafe = menu?.filter((d) => !d.safe_for_user) ?? [];
  return (
    <div className="genie friend">
      <main>
        <p className="brand"><Lamp working={saving} />Twiggy Genie</p>
        <h1>{title}</h1>
        <p className="lead">{lead}</p>
        {problem && <p className="problem" role="alert">{problem}</p>}
        {!me && open && <Join saving={saving} onJoin={(body) => run(() => api<GroupView>("POST", path, body))} />}
        {open && done && <button className="primary again" disabled={saving} onClick={() => finish(false)}>{count ? "Change my dishes" : "Add a dish"}</button>}
        {choosing && (menu ? <>
          {safe.length === 0 && <p>Nothing on this menu fits your limits. Ask {host} to order you something separately.</p>}
          <ul className="menu">
            {safe.map((d) => (
              <li key={d.dish_id} className={amount(d.dish_id) ? "in" : ""}>
                <span className={`mark ${d.veg_type}`} role="img" aria-label={{ veg: "Vegetarian", egg: "Has egg", nonveg: "Not vegetarian" }[d.veg_type]} />
                <p><b>{d.name}</b><small>{[`Spice ${d.spice_level} of 5`, d.allergens.length && `contains ${d.allergens.map((a) => allergenName(a).toLowerCase()).join(", ")}`].filter(Boolean).join(", ")}</small></p>
                <span className="price">{rupees(d.price)}</span>
                {amount(d.dish_id) ? (
                  <span className="quantity">
                    <button disabled={saving} aria-label={`One less ${d.name}`} onClick={() => set(d.dish_id, amount(d.dish_id) - 1)}>−</button>
                    {amount(d.dish_id)}
                    <button disabled={saving || amount(d.dish_id) >= MOST} aria-label={`One more ${d.name}`} onClick={() => set(d.dish_id, amount(d.dish_id) + 1)}>+</button>
                  </span>
                ) : <button className="outline" disabled={saving} aria-label={`Add ${d.name}`} onClick={() => set(d.dish_id, 1)}>Add</button>}
              </li>
            ))}
          </ul>
          {unsafe.length > 0 && <details className="trace"><summary>{unsafe.length} {unsafe.length === 1 ? "dish doesn't" : "dishes don't"} fit your limits</summary><p>{unsafe.map((d) => d.name).join(", ")}</p></details>}
        </> : !problem && <p>Fetching the menu…</p>)}
      </main>

      <aside className="panel" id="dabba" aria-label="Your share">
        <h2>{me ? "Your share" : "So far"}</h2>
        <p className="from">{me ? (count ? `You owe ${host === "Your friend" ? "your friend" : host} ${rupees(mine!.total)}` : "Dishes you add stack up here.") : view.restaurant.name}</p>
        <Dabba id={me ? "mine" : ""} city={view.city} count={`${count}`} stage={order?.status ?? "open"}>
          {mine?.items.map((i) => <Tier key={i.dish_id}><b>{i.quantity} × {i.name}</b><span className="price">{rupees(i.line_total)}</span></Tier>)}
          {count === 0 && <div className="tier hollow">Empty for now</div>}
        </Dabba>
        {choosing && <button className={count ? "primary finish" : "outline"} disabled={saving} onClick={() => finish(true)}>{count ? "I'm done" : "Nothing for me"}</button>}
        {others.length > 0 && (
          <section className="friends" aria-label="Everyone else">
            <h3>Also in this order</h3>
            <ul>{others.map((p) => <li key={p.id}><p className="line"><b>{p.name}</b><span className="hint">{p.done && p.items.length ? "Done" : ""}</span></p><p className="hint">{p.items.map((i) => `${i.quantity} × ${i.name}`).join(", ") || (p.done ? "Not ordering" : "Still choosing")}</p></li>)}</ul>
          </section>
        )}
      </aside>
      {choosing && count > 0 && <div className="share-bar"><a href="#dabba"><b>{count} {count === 1 ? "dish" : "dishes"}, {rupees(mine!.total)}</b></a><button disabled={saving} onClick={() => finish(true)}>I'm done</button></div>}
    </div>
  );
}

function Join({ saving, onJoin }: { saving: boolean; onJoin: (body: object) => void }) {
  const [taste, setTaste] = useState(tasteFrom());
  const [name, setName] = useState("");
  return (
    <form onSubmit={(e: FormEvent) => {
      e.preventDefault();
      const { diet, allergens } = tasteToProfile(taste);
      onJoin({ name: name.trim(), diet, allergens });
    }}>
      <Field label="Your first name" value={name} onValue={setName} autoComplete="given-name" rule={checkFriendName} early={(v) => v.trim().length > 20} />
      <DietFields value={taste} onChange={setTaste} />
      <button className="primary" disabled={saving}>{saving ? "Joining…" : "See the menu"}</button>
    </form>
  );
}
