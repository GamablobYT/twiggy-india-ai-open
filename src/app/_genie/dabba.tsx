"use client";

import { useEffect, useRef, type ReactNode } from "react";
import type { mountTiffin, Stage, TiffinState } from "./tiffin";

const CODES: Record<string, string> = { Bengaluru: "BLR", Mumbai: "BOM", Delhi: "DEL", Hyderabad: "HYD", Chennai: "MAA", Pune: "PNQ" };

/**
 * A steel tiffin carrier. Each child is one tier; the lid carries a painted code, as real ones do.
 * It is drawn flat in CSS first, then in 3D once that has loaded and is on screen.
 * Browsers without WebGL keep the flat one.
 */
export function Dabba({ id = "", city, count, stage, children }: { id?: string; city: string; count: string; stage: Stage; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null), stack = useRef<HTMLDivElement>(null);
  const model = useRef<ReturnType<typeof mountTiffin>>(null);
  const code = CODES[city] ?? city;
  const state = useRef<TiffinState>({ id, code, count, stage });

  // Runs on every render, because the dishes inside may have changed.
  useEffect(() => {
    state.current = { id, code, count, stage };
    model.current?.update(state.current);
  });

  useEffect(() => {
    let gone = false;
    const seen = new IntersectionObserver(async ([entry]) => {
      if (!entry!.isIntersecting) return;
      seen.disconnect();
      try {
        const { mountTiffin } = await import("./tiffin");
        if (!gone) model.current = mountTiffin(root.current!, stack.current!, state.current);
      } catch (e) {
        console.warn("Showing the flat tiffin, because the 3D one could not start.", e);
      }
    });
    seen.observe(root.current!);
    return () => {
      gone = true;
      seen.disconnect();
      model.current?.dispose();
      model.current = null;
    };
  }, []);

  return (
    <div className={`dabba ${stage === "open" ? "" : "sealed"}`} ref={root}>
      <div className="dabba-handle" aria-hidden="true" />
      <div className="dabba-lid" aria-hidden="true"><span>{code}</span><i /><span>{count}</span></div>
      <div className="dabba-stack" ref={stack}>{children}</div>
      <div className="dabba-foot" aria-hidden="true" />
    </div>
  );
}

export const Tier = ({ children }: { children: ReactNode }) => <div className="tier">{children}</div>;
