import type { ReactNode } from "react";

const CODES: Record<string, string> = { Bengaluru: "BLR", Mumbai: "BOM", Delhi: "DEL", Hyderabad: "HYD", Chennai: "MAA", Pune: "PNQ" };

/** A steel tiffin carrier. Each child is one tier; the lid carries a painted code, as real ones do. */
export function Dabba({ city, count, sealed = false, children }: { city: string; count: string; sealed?: boolean; children: ReactNode }) {
  return (
    <div className={`dabba ${sealed ? "sealed" : ""}`}>
      <div className="dabba-handle" aria-hidden="true" />
      <div className="dabba-lid" aria-hidden="true"><span>{CODES[city] ?? city}</span><i /><span>{count}</span></div>
      <div className="dabba-stack">{children}</div>
      <div className="dabba-foot" aria-hidden="true" />
    </div>
  );
}

export const Tier = ({ children }: { children: ReactNode }) => <div className="tier">{children}</div>;
