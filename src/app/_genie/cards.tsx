import { Fragment, useState } from "react";
import type { StepDetails } from "@/agent/chat";
import type { PreviewCard } from "@/agent/events";
import { SAYS } from "@/core/rules";
import type { OrderOutput } from "@/core/schemas";
import { api, rupees } from "./api";
import type { Step } from "./feed";

export function Steps({ steps, live }: { steps: Step[]; live: boolean }) {
  const [details, setDetails] = useState<StepDetails[] | null>(null);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState("");

  async function toggle() {
    setProblem("");
    if (open || details) return setOpen(!open);
    try {
      setDetails(await api<StepDetails[]>("GET", `/api/genie/steps?ids=${steps.map((s) => s.id).join()}`));
      setOpen(true);
    } catch (e) {
      setProblem((e as Error).message);
    }
  }
  const list = (
    <ol className="steps">
      {steps.map((s) => (
        <li key={s.id} className={s.state}>
          <span>{s.label}</span>
          {s.detail && <small>{s.state === "refused" ? "Stopped: " : ""}{s.detail}</small>}
          {open && !live && <Call call={details?.find((d) => d.id === s.id)} />}
        </li>
      ))}
    </ol>
  );
  if (live) return list;
  return <details className="trace"><summary>How I got here, {steps.length} {steps.length === 1 ? "step" : "steps"}</summary>
    {list}
    <button className="technical" aria-expanded={open} onClick={toggle}>{open ? "Hide" : "Show"} technical details</button>
    {problem && <p className="problem" role="alert">{problem}</p>}
  </details>;
}

/** One tool call as it really went: the MCP tool, what Genie sent and what the server answered. */
function Call({ call }: { call: StepDetails | undefined }) {
  if (!call) return <small>This step wasn't saved, because the reply was cut short.</small>;
  const blocks = [["Sent", call.input], [call.ok ? "Got back" : "Refused with", call.result]] as const;
  return (
    <dl className="call">
      <dt>Tool</dt><dd><code>{call.name}</code></dd>
      {blocks.map(([title, value]) => (
        <Fragment key={title}><dt>{title}</dt><dd><pre tabIndex={0} aria-label={`${title}, ${call.name}`}>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</pre></dd></Fragment>
      ))}
    </dl>
  );
}

export function Preview({ card, live, busy, onReply }: { card: PreviewCard; live: boolean; busy: boolean; onReply: (text: string) => void }) {
  return (
    <section className={`bill ${live ? "" : "stale"}`} aria-label="Order preview">
      <h3>{card.level === 2 ? "Please check once more" : card.restaurant}</h3>
      <ul>
        {card.items.map((i, n) => <li key={n}><span>{i.quantity} × {i.name}{i.added_by && <small>{i.added_by}</small>}</span><span>{rupees(i.line_total)}</span></li>)}
      </ul>
      <p className="total"><span>Total</span><span>{rupees(card.total)}</span></p>
      <p className="where">About {card.eta_minutes} min to {card.delivery_address}</p>
      {card.warnings.map((w) => <p className="warn" key={w}>{w.replace("the user's", "your")}</p>)}
      {live ? (
        <div className="actions">
          <button className="primary" disabled={busy} onClick={() => onReply(SAYS.yes)}>{card.level === 2 ? "Yes, order anyway" : `Confirm ${rupees(card.total)}`}</button>
          <button className="quiet" disabled={busy} onClick={() => onReply(SAYS.no)}>Not this</button>
        </div>
      ) : <p className="where">This preview is no longer active.</p>}
    </section>
  );
}

const STAGES = [
  ["PLACED", "Placed"], ["ACCEPTED", "Accepted"], ["PREPARING", "Cooking"], ["OUT_FOR_DELIVERY", "On the way"], ["DELIVERED", "Delivered"],
] as const;
export const HEADLINE: Record<string, string> = {
  PLACED: "Waiting for the restaurant", ACCEPTED: "The restaurant said yes", PREPARING: "Your food is cooking",
  OUT_FOR_DELIVERY: "Your dabba is on its way", DELIVERED: "Delivered. Enjoy!", CANCELLED: "This order was cancelled",
};
/** The same in a word or two, for small spaces. */
export const SHORT: Record<string, string> = { ...Object.fromEntries(STAGES), PLACED: "Waiting", CANCELLED: "Cancelled" };
export const isOver = (o: OrderOutput) => o.status === "DELIVERED" || o.status === "CANCELLED";

/** How far an order has got, as a thin line of steps. */
export function Journey({ status }: { status: string }) {
  const at = STAGES.findIndex(([s]) => s === status);
  return <span className="journey" aria-hidden="true">{STAGES.map(([id], i) => <u key={id} className={i < at || status === "DELIVERED" ? "past" : i === at ? "now" : ""} />)}</span>;
}

/** The order's journey. It moves by itself as updates are pushed from the server. */
export function Tracker({ order }: { order: OrderOutput }) {
  const at = STAGES.findIndex(([s]) => s === order.status);
  return (
    <section className={`track ${order.status === "CANCELLED" ? "cancelled" : ""}`} aria-label={`Order ${order.order_id}`}>
      <h3 aria-live="polite">{HEADLINE[order.status]}</h3>
      {at >= 0 && (
        <ol style={{ "--at": at } as React.CSSProperties}>
          {STAGES.map(([id, name], i) => <li key={id} className={i < at ? "past" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}>{name}</li>)}
        </ol>
      )}
      <p className="where">{order.restaurant.name}. {order.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}. {rupees(order.total)}</p>
      <p className="where">{order.order_id}</p>
    </section>
  );
}
