"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { GroupView } from "@/core/group";
import { checkFriendName } from "@/core/rules";
import { useAmounts, withWanted } from "./amounts";
import { api, rupees } from "./api";
import { Lamp } from "./art";
import { HEADLINE } from "./cards";
import { Dabba, Tier } from "./dabba";
import { Field } from "./field";
import { MenuList, type MenuDish } from "./menu";
import { allergenName, DietFields, DIET_NAMES, tasteFrom, tasteToProfile } from "./profile-fields";

const CHECK_MS = 3000, MOST = 10;

/** What a friend sees when they open the link of a group order. They need no account. */
export function FriendPage({ initial }: { initial: GroupView }) {
  const [view, showView] = useState(initial);
  const newest = useRef(initial); // the same, but before the next render
  function setView(next: GroupView) {
    newest.current = next;
    showView(next);
  }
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
  const [wanted, amounts] = useAmounts({
    saved: (id) => newest.current.people.find((p) => p.id === joined)?.items.find((i) => i.dish_id === id)?.quantity ?? 0,
    save: async (dish_id, quantity) => setView(await api<GroupView>("PATCH", path, { dish_id, quantity })),
    failed: async (error) => {
      await api<GroupView>("GET", path).then(setView, () => {});
      setProblem(error.message);
    },
  });
  const over = status === "ended" || order?.status === "DELIVERED" || order?.status === "CANCELLED";
  useEffect(() => {
    if (over) return;
    let asking = false;
    const timer = setInterval(async () => {
      if (document.hidden || asking || !amounts.idle) return;
      const { version } = amounts;
      asking = true;
      const next = await api<GroupView>("GET", path).catch(() => null);
      asking = false;
      if (next && version === amounts.version) setView(next); // else this person has changed something since
    }, CHECK_MS);
    return () => clearInterval(timer);
  }, [over, path, amounts]);

  async function run(work: () => Promise<GroupView>) {
    setSaving(true);
    setProblem("");
    try {
      setView(await amounts.inTurn(work));
    } catch (e) {
      setProblem((e as Error).message);
      setView(await api<GroupView>("GET", path).catch(() => newest.current));
    } finally {
      setSaving(false);
    }
  }

  const saved = view.people.find((p) => p.id === joined);
  const items = saved && withWanted(saved.items, wanted, (d, quantity) => ({ dish_id: d.dish_id, name: d.name, quantity, line_total: d.price * quantity }));
  const mine = saved && { ...saved, items: items!, total: items!.reduce((n, i) => n + i.line_total, 0) }, others = view.people.filter((p) => p.id !== joined);
  const count = mine?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
  const done = mine?.done ?? false, choosing = open && Boolean(me) && !done;
  const amount = (id: string) => mine?.items.find((i) => i.dish_id === id)?.quantity ?? 0;
  function step(dish: MenuDish, by: number) {
    setProblem("");
    amounts.step(dish.dish_id, by, MOST, { dish });
  }
  const finish = (done: boolean) => run(() => api<GroupView>("PATCH", path, { done }));

  const title = order ? HEADLINE[order.status]! : status === "ended" ? "This group order is over" : status === "locked" ? `${host} has closed this order` : done ? `All set, ${me!.name}` : me ? `What would you like, ${me.name}?` : `${host} is ordering from ${view.restaurant.name}`;
  const lead = order ? (order.status === "CANCELLED" ? `${host} cancelled it.` : `${view.restaurant.name}, about ${order.eta_minutes} min in all.`)
    : status === "ended" ? `Ask ${host} for a new link if you're still hungry.`
    : status === "locked" ? (count ? "Your dishes are in. It's about to be ordered." : "It can't take new dishes now.")
    : done ? `${count ? "Your dishes are in." : "You're not having anything."} ${host} places the order, and until then you can still change your mind.`
    : me ? `${view.restaurant.name}. ${[DIET_NAMES[me.diet], ...me.allergens.map((a) => `no ${allergenName(a).toLowerCase()}`)].join(", ")}.`
    : "Add your own dishes to the order. You only see what you can eat.";

  return (
    <div className="genie friend">
      <main>
        <p className="brand"><Lamp working={saving} />Twiggy Genie</p>
        <h1>{title}</h1>
        <p className="lead">{lead}</p>
        {problem && <p className="problem" role="alert">{problem}</p>}
        {!me && open && <Join saving={saving} onJoin={(body) => run(() => api<GroupView>("POST", path, body))} />}
        {open && done && <button className="primary again" disabled={saving} onClick={() => finish(false)}>{count ? "Change my dishes" : "Add a dish"}</button>}
        {choosing && (menu
          ? <MenuList dishes={menu} amount={amount} off={saving} most={MOST} empty={`Nothing on this menu fits your limits. Ask ${host} to order you something separately.`} onStep={step} />
          : !problem && <p>Fetching the menu…</p>)}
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
