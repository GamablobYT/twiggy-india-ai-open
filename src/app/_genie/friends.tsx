import { useState, useSyncExternalStore } from "react";
import type { HostGroup } from "@/core/group";
import type { CartOutput } from "@/core/schemas";
import type { Amounts } from "./amounts";
import { api, rupees } from "./api";

export type GroupReply = { group: HostGroup | null; cart: CartOutput };

const never = () => () => {};
/** This site's address, which only the browser knows for sure. Empty while the server draws the page. */
const useOrigin = () => useSyncExternalStore(never, () => window.location.origin, () => "");

/** The host's side of a group order: the link, who has joined, and what each of them owes. */
export function Friends({ group, busy, inTurn, onChange }: { group: HostGroup | null; busy: boolean; inTurn: Amounts["inTurn"]; onChange: (r: GroupReply) => void }) {
  const origin = useOrigin();
  const [working, setWorking] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);

  async function run(method: string, body?: unknown) {
    setWorking(true);
    setNote(null);
    try {
      onChange(await inTurn(() => api<GroupReply>(method, "/api/group", body)));
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true });
    } finally {
      setWorking(false);
    }
  }

  const off = busy || working;
  if (!group) {
    return (
      <div className="friends">
        <button className="outline" disabled={off} onClick={() => run("POST")}>Order with friends</button>
        {note && <p className="problem" role="alert">{note.text}</p>}
      </div>
    );
  }

  const { people } = group, everyone = people.length > 0 && people.every((p) => p.done);
  const link = `${origin}/g/${group.code}`;
  async function share() {
    // Phones have a share sheet. Elsewhere, copying is what people expect.
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      await navigator.share({ title: "Add your dishes to our order", url: link }).catch(() => {}); // they closed the sheet
      return;
    }
    try {
      await navigator.clipboard.writeText(link);
      setNote({ text: "Link copied. Send it to your friends." });
    } catch {
      setNote({ text: "Couldn't copy it. Select the link and copy it yourself.", bad: true });
    }
  }

  return (
    <section className="friends" aria-label="Order with friends">
      <h3>{!group.open ? "Closed to new dishes" : everyone ? "Everyone who joined is done" : "Friends can add dishes"}</h3>
      {group.open && <>
        <p className="link"><code>{link.replace(/^https?:\/\//, "")}</code><button className="primary" onClick={share}>Share</button></p>
      </>}
      {note && <p className={note.bad ? "problem" : "good"} role="status">{note.text}</p>}
      {people.length === 0 ? <p className="hint">Nobody has joined yet. Everyone picks from the same menu, within their own diet and allergies.</p> : (
        <ul>
          {people.map((p) => (
            <li key={p.id}>
              <p className="line"><b>{p.name}</b><b>{p.items.length ? rupees(p.total) : ""}</b></p>
              <p className="hint">{!p.items.length ? (p.done ? "Not ordering" : "Still choosing") : p.done ? "Done" : group.open ? "Still adding" : ""}</p>
              {p.items.map((i) => (
                <p className="line" key={i.dish_id}>
                  <span>{i.quantity} × {i.name}</span>
                  <button disabled={off} aria-label={`Remove ${i.name}, added by ${p.name}`} onClick={() => run("PATCH", { remove: { member_id: p.id, dish_id: i.dish_id } })}>Remove</button>
                </p>
              ))}
            </li>
          ))}
        </ul>
      )}
      <p className="links">
        <button disabled={off} onClick={() => run("PATCH", { open: !group.open })}>{group.open ? "That's everyone" : "Let friends add more"}</button>
        <button disabled={off} onClick={() => run("DELETE")}>End group order</button>
      </p>
    </section>
  );
}
