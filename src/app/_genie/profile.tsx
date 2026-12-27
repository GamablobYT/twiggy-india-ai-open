import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CITIES, CITY_NAMES, cityAt, distanceKm, type City } from "@/core/geo";
import { checkAddress, checkCurrentPassword, checkEmail, checkName, checkNewPassword } from "@/core/rules";
import type { OrderOutput } from "@/core/schemas";
import { api, rupees } from "./api";
import { MiniDabba } from "./art";
import { isOver, SHORT } from "./cards";
import { Field, firstInvalid } from "./field";
import { findMe } from "./locate";
import { CityField, ProfileFields, tasteFrom, tasteToProfile, type Profile } from "./profile-fields";

const TABS = ["Food", "Delivery", "Orders", "Account"] as const;
type Tab = (typeof TABS)[number];

type Props = {
  profile: Profile; orders: OrderOutput[]; busy: boolean;
  onSaved: (p: Profile) => Promise<void>; onOrder: (o: OrderOutput) => void; onReorder: (text: string) => void; onClose: () => void;
};

export function ProfileDialog({ profile, orders, busy, onSaved, onOrder, onReorder, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<Tab>("Food");
  useEffect(() => dialog.current?.showModal(), []);

  return (
    <dialog ref={dialog} className="profile" aria-label="Your profile" onClose={onClose} onClick={(e) => e.target === e.currentTarget && dialog.current?.close()}>
      <header>
        <span className="initial" aria-hidden="true">{profile.name[0]!.toUpperCase()}</span>
        <h2>{profile.name}<small>{profile.email ?? "Not saved yet"}</small></h2>
        <button className="quiet" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <nav aria-label="Profile sections">
        {TABS.map((t) => <button key={t} aria-current={t === tab ? "page" : undefined} onClick={() => setTab(t)}>{t}</button>)}
      </nav>
      {/* Hidden, not removed, so switching tabs keeps what was typed. */}
      <div hidden={tab !== "Food" && tab !== "Delivery"}><Limits tab={tab} onTab={setTab} profile={profile} onSaved={onSaved} /></div>
      {tab === "Orders" && <Orders orders={orders} busy={busy} onOrder={onOrder} onReorder={onReorder} />}
      <div hidden={tab !== "Account"}><Account profile={profile} onSaved={onSaved} /></div>
    </dialog>
  );
}

/** Runs one request at a time and keeps its outcome next to the button that started it. */
/** On a phone the end of the form can be out of sight. */
const reveal = (e: HTMLElement | null) => e?.scrollIntoView({ block: "nearest" });

function useAction() {
  const [state, setState] = useState({ busy: false, error: "", done: "" });
  async function run(work: () => Promise<string | void>) {
    setState({ busy: true, error: "", done: "" });
    try {
      setState({ busy: false, error: "", done: (await work()) ?? "" });
    } catch (e) {
      setState({ busy: false, error: (e as Error).message, done: "" });
    }
  }
  const note = state.error ? <p ref={reveal} className="problem" role="alert">{state.error}</p> : state.done ? <p ref={reveal} className="done" role="status">{state.done}</p> : null;
  return { busy: state.busy, run, note };
}

// ---- food and delivery, saved together ----

const isCentre = (address: string) => address.startsWith("City centre, ");
const samePlace = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => distanceKm(a, b) < 0.05;

function Limits({ tab, onTab, profile, onSaved }: { tab: Tab; onTab: (t: Tab) => void; profile: Profile; onSaved: Props["onSaved"] }) {
  const [taste, setTaste] = useState(tasteFrom(profile));
  const [address, setAddress] = useState(profile.address);
  const [point, setPoint] = useState({ lat: profile.lat, lng: profile.lng });
  /** After "Use my location": the address on the map there, if it has one, and what stood in the box before. */
  const [found, setFound] = useState<{ address: string | null; before: string } | null>(null);
  /** The browser is asking the user whether we may have their location. */
  const [asking, setAsking] = useState(false);
  const save = useAction(), locate = useAction();
  /** Finding someone takes a while, and they can go on filling in the form meanwhile. */
  const now = useRef({ city: taste.city, address });
  useEffect(() => { now.current = { city: taste.city, address }; });
  const centre = CITIES[taste.city as City];

  function moveTo(city: string) {
    setTaste((t) => ({ ...t, city }));
    // An address in the old city is no use in the new one.
    const home = city === profile.city;
    setAddress(home ? profile.address : `City centre, ${city}`);
    setPoint(home ? { lat: profile.lat, lng: profile.lng } : CITIES[city as City]);
    setFound(null);
  }
  const useMyLocation = () => locate.run(async () => {
    const at = await findMe(navigator, setAsking);
    const city = cityAt(at);
    if (!city) throw new Error(`Twiggy doesn't deliver where you are yet. It's in ${CITY_NAMES.join(", ")}.`);
    const { address: there } = await api<{ address: string | null }>("POST", "/api/me/where", at).catch(() => ({ address: null }));
    const moved = city !== now.current.city, typed = now.current.address !== address;
    if (moved) moveTo(city);
    setPoint(at);
    if (typed) setAddress(now.current.address); // they wrote it while we looked, so it stays
    // Without a street, the old address stays, except that the city centre is no longer where they are.
    setFound({ address: there, before: moved || typed ? "" : found?.address === address ? found.before : address });
    if (typed) return;
    if (there) setAddress(there);
    else if (isCentre(address) || moved) setAddress("");
  });
  function useCentre() {
    setPoint(centre);
    if (found && address === (found.address ?? "")) setAddress(found.before || `City centre, ${taste.city}`);
    setFound(null);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    save.run(async () => {
      await onSaved(await api<Profile>("PATCH", "/api/me", { ...tasteToProfile(taste), address: address.trim(), ...point }));
      return "Saved. Genie uses this from your next message.";
    });
  }

  /** Saving covers both tabs, so a mistake on the hidden one brings it to the front. */
  const showMistake = (t: Tab) => (e: FormEvent<HTMLElement>) => {
    if (e.target === firstInvalid((e.target as HTMLInputElement).form)) onTab(t);
  };

  return (
    <form onSubmit={submit}>
      <div className="body" hidden={tab !== "Food"} onInvalidCapture={showMistake("Food")}>
        <p className="hint">Genie never bends your diet or allergies. Going over your budget takes a second yes.</p>
        <ProfileFields value={taste} onChange={setTaste} />
      </div>
      <div className="body" hidden={tab !== "Delivery"} onInvalidCapture={showMistake("Delivery")}>
        <CityField value={taste.city} onChange={moveTo} />
        <Field label="Address for the rider" rows={2} value={address} onValue={setAddress} autoComplete="street-address" rule={checkAddress} early={(v) => v.trim().length > 200} />
        <div className="place">
          <p><b>{samePlace(point, centre) ? `Delivery times start from the centre of ${taste.city}` : "Delivery times are for your location"}</b>
            <span role="status">{asking ? "Your browser is asking to share your location. Choose Allow." : found ? (found.address ? "This can be inaccurate, so check the address. Add your flat or building, then save." : "This can be inaccurate, and we couldn't find your street's name. Type your address, then save.") : samePlace(point, centre) ? "Share your location for times that fit your street." : `${distanceKm(point, centre).toFixed(1)} km from the centre of ${taste.city}`}</span></p>
          <button type="button" className="outline" disabled={locate.busy} onClick={useMyLocation}>{asking ? "Waiting for you…" : locate.busy ? "Finding you…" : "Use my location"}</button>
          {!samePlace(point, centre) && <button type="button" className="quiet" onClick={useCentre}>Use the city centre</button>}
          {found?.address && found.before && !isCentre(found.before) && address === found.address && <button type="button" className="quiet" onClick={() => setAddress(found.before)}>Put my old address back</button>}
          {found?.address && <small>Address from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a></small>}
        </div>
        {locate.note}
      </div>
      {save.note}
      <div className="actions"><button className="primary" disabled={save.busy}>{save.busy ? "Saving…" : "Save changes"}</button></div>
    </form>
  );
}

// ---- orders ----

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

function Orders({ orders, busy, onOrder, onReorder }: Pick<Props, "orders" | "busy" | "onOrder" | "onReorder">) {
  const cancel = useAction();
  if (!orders.length) return <div className="blank"><MiniDabba /><p>No orders yet. Tell Genie what you're craving and your first one shows up here.</p></div>;
  return (
    <div className="body">
      {cancel.note}
      <ul className="past-orders">
        {orders.map((o) => {
          const list = (items: typeof o.items) => items.map((i) => `${i.quantity} × ${i.name}`).join(", ");
          const own = list(o.items.filter((i) => !i.added_by)); // friends chose theirs by their own limits
          return (
            <li key={o.order_id}>
              <MiniDabba status={o.status} />
              <div>
                <p className="line"><b>{o.restaurant.name}</b><b>{rupees(o.total)}</b></p>
                <p>{list(o.items)}</p>
                <p className="where">{SHORT[o.status]}, {when(o.timeline[0]!.at)}, {o.order_id}</p>
                <p className="links">
                  {isOver(o) && own && <button disabled={busy} onClick={() => onReorder(`Order ${own} from ${o.restaurant.name} again`)}>Order again</button>}
                  {o.can_cancel && <button disabled={cancel.busy} onClick={() => cancel.run(async () => {
                    onOrder(await api<OrderOutput>("POST", `/api/orders/${o.order_id}/cancel`));
                    return `Cancelled your order from ${o.restaurant.name}.`;
                  })}>Cancel order</button>}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---- account ----

const formValues = (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
};

function Account({ profile, onSaved }: { profile: Profile; onSaved: Props["onSaved"] }) {
  const account = useAction(), password = useAction(), leave = useAction();
  const [sure, setSure] = useState(false);
  const [current, setCurrent] = useState("");
  const [changes, setChanges] = useState(0);

  function logout() {
    // A guest has no way back in.
    if (!profile.email && !sure) return setSure(true);
    leave.run(async () => {
      await api("POST", "/api/auth/logout");
      window.location.reload();
    });
  }

  return (
    <div className="body">
      {profile.email ? (
        <form onSubmit={(e) => {
          const { name } = formValues(e);
          account.run(async () => { await onSaved(await api<Profile>("PATCH", "/api/me", { name })); return "Name saved."; });
        }}>
          <Field label="Name" name="name" initial={profile.name} autoComplete="name" rule={checkName} />
          {account.note}
          <div className="actions"><button className="outline" disabled={account.busy}>Save name</button></div>
        </form>
      ) : (
        <form onSubmit={(e) => {
          const { name, email, password } = formValues(e);
          account.run(async () => {
            await onSaved(await api<Profile>("POST", "/api/me/account", { name, email, password }));
            return "Account saved. Log in with this email from any browser.";
          });
        }}>
          <h3>Keep this account</h3>
          <p className="hint">You're a guest, so logging out loses your orders and chat. Add an email to keep them.</p>
          <Field label="Name" name="name" initial={profile.name === "Guest" ? "" : profile.name} autoComplete="name" rule={checkName} />
          <div className="pair">
            <Field label="Email" name="email" type="email" autoComplete="email" rule={checkEmail} />
            <Field label="Password" name="password" type="password" autoComplete="new-password" rule={checkNewPassword} hint="8 characters or more." />
          </div>
          {account.note}
          <div className="actions"><button className="primary" disabled={account.busy}>{account.busy ? "Saving…" : "Save my account"}</button></div>
        </form>
      )}

      <Assistants />

      {profile.email && (
        <Section title="Change password">
          <form key={changes} onSubmit={(e) => {
            const { password: next } = formValues(e);
            password.run(async () => {
              await api("POST", "/api/me/password", { current, password: next });
              setCurrent("");
              setChanges((n) => n + 1); // empties the form
              return "Password changed. Your other browsers are logged out.";
            });
          }}>
            <input type="email" name="username" autoComplete="username" value={profile.email} readOnly hidden />
            <div className="pair">
              <Field label="Current password" name="current" type="password" autoComplete="current-password" value={current} onValue={setCurrent} rule={checkCurrentPassword} />
              <Field
                label="New password" name="password" type="password" autoComplete="new-password" hint="8 characters or more."
                rule={(v) => checkNewPassword(v) || (v === current ? "Choose one that's different from the current password." : "")}
              />
            </div>
            {password.note}
            <div className="actions"><button className="outline" disabled={password.busy}>Change password</button></div>
          </form>
        </Section>
      )}

      {sure && <p className="problem" role="alert">You're a guest. Once you log out, this chat and its orders can't be opened again.</p>}
      {leave.note}
      <div className="actions">
        <button className="quiet" disabled={leave.busy} onClick={logout}>{sure ? "Log out anyway" : "Log out"}</button>
        {sure && <button className="quiet" onClick={() => setSure(false)}>Stay</button>}
      </div>
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <details className="section"><summary>{title}</summary><div>{children}</div></details>
);

type Connected = { id: string; created_at: string; expires_at: string };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

/** How each client is told about the server. */
const SETUP: Record<string, { hint: string; text: (url: string, token: string) => string }> = {
  "Claude Desktop": {
    hint: "Settings, Developer, Edit config. Paste this, then restart Claude. It needs Node.js.",
    // Kept in env because some versions split an argument that has a space.
    text: (url, token) => JSON.stringify({ mcpServers: { twiggy: {
      command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${TWIGGY_AUTH}"], env: { TWIGGY_AUTH: `Bearer ${token}` },
    } } }, null, 2),
  },
  Cursor: {
    hint: "Paste this into .cursor/mcp.json.",
    text: (url, token) => JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
  },
  "Claude Code": {
    hint: "Run this in a terminal.",
    text: (url, token) => `claude mcp add --transport http twiggy ${url} --header "Authorization: Bearer ${token}"`,
  },
  Other: {
    hint: "Any client that speaks MCP over HTTP needs this address and header.",
    text: (url, token) => `${url}\nAuthorization: Bearer ${token}`,
  },
};

function Assistants() {
  const [list, setList] = useState<Connected[]>([]);
  const [token, setToken] = useState("");
  const [client, setClient] = useState("Claude Desktop");
  const action = useAction(), copy = useAction();
  const load = async () => setList((await api<{ tokens: Connected[] }>("GET", "/api/tokens")).tokens);
  useEffect(() => void load().catch(() => {}), []);
  const setup = SETUP[client]!;
  const text = token && setup.text(`${window.location.origin}/mcp`, token);

  return (
    <Section title="Connect another assistant">
      <p className="hint">Order through Claude Desktop, Cursor or any app that speaks MCP. Your diet, allergies and budget hold there too.</p>
      {token ? <>
        <div className="choices" role="group" aria-label="Which app">
          {Object.keys(SETUP).map((c) => <label key={c}><input type="radio" name="client" checked={client === c} onChange={() => setClient(c)} /><span>{c}</span></label>)}
        </div>
        <p>{setup.hint}</p>
        <pre tabIndex={0}>{text}</pre>
        <p className="hint">Copy it now. The key in it is like a password and won't be shown again.</p>
        {copy.note}
        <div className="actions"><button className="outline" onClick={() => copy.run(async () => {
          await navigator.clipboard.writeText(text).catch(() => { throw new Error("Couldn't copy. Select the text and copy it yourself."); });
          return "Copied.";
        })}>Copy</button></div>
      </> : (
        <div className="actions"><button className="outline" disabled={action.busy} onClick={() => action.run(async () => {
          setToken((await api<{ token: string }>("POST", "/api/tokens")).token);
          await load();
        })}>Create a key</button></div>
      )}
      {action.note}
      {list.length > 0 && (
        <ul className="keys">
          {list.map((c) => (
            <li key={c.id}><span>Key made {day(c.created_at)}, works until {day(c.expires_at)}</span>
              <button aria-label={`Disconnect the key made ${day(c.created_at)}`} disabled={action.busy} onClick={() => action.run(async () => {
                await api("DELETE", `/api/tokens/${c.id}`);
                setToken("");
                await load();
                return "Disconnected.";
              })}>Disconnect</button></li>
          ))}
        </ul>
      )}
    </Section>
  );
}
