"use client";

import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import type { mountTiffin, Stage, TiffinState } from "./tiffin";

const CODES: Record<string, string> = { Bengaluru: "BLR", Mumbai: "BOM", Delhi: "DEL", Hyderabad: "HYD", Chennai: "MAA", Pune: "PNQ" };

/**
 * A steel tiffin carrier. Each child is one tier; the lid carries a painted code, as real ones do.
 * It is drawn flat in CSS first, then in 3D once that has loaded and is on screen.
 * Browsers without WebGL keep the flat one.
 *
 * On phones `label` is written on the lid instead of the code, and with `peek` only the lid shows.
 */
export function Dabba({ id = "", city, count, stage, peek = false, label, onLid, children }: {
  id?: string; city: string; count: string; stage: Stage; peek?: boolean; label?: ReactNode; onLid?: () => void; children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null), stack = useRef<HTMLDivElement>(null), plate = useRef<HTMLDivElement>(null);
  const model = useRef<ReturnType<typeof mountTiffin>>(null);
  const code = CODES[city] ?? city;
  const state = useRef<TiffinState>({ id, code, count, stage, peek });

  // Runs on every render, because the dishes inside may have changed.
  useEffect(() => {
    state.current = { id, code, count, stage, peek };
    model.current?.update(state.current);
  });

  useEffect(() => {
    let gone = false;
    const seen = new IntersectionObserver(async ([entry]) => {
      if (!entry!.isIntersecting) return;
      seen.disconnect();
      try {
        const { mountTiffin } = await import("./tiffin");
        if (!gone) model.current = mountTiffin(root.current!, stack.current!, plate.current!, state.current);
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
      <div className="dabba-lid" aria-hidden="true">
        <span>{code}</span><i /><span>{count}</span>
        <div className="lid-label" ref={plate}>{label}</div>
        {onLid && <button className="lid-tap" aria-label="Open the dabba" tabIndex={-1} onClick={onLid} />}
      </div>
      <div className="dabba-stack" ref={stack}>{children}</div>
      <div className="dabba-foot" aria-hidden="true" />
    </div>
  );
}

export const Tier = ({ children }: { children: ReactNode }) => <div className="tier">{children}</div>;

/** How much of the first tier shows below the lid, in pixels. */
const RIM = 7;

/**
 * On phones the dabba stands behind the message box with only its lid showing, and
 * `slot` is the gap the page leaves for it. This measures where that is, for the CSS.
 */
export function useLidInSlot(page: RefObject<HTMLElement | null>, slot: RefObject<HTMLElement | null>, panel: RefObject<HTMLElement | null>, column: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = page.current!, gap = slot.current!, sheet = panel.current!, inner = sheet.querySelector(".inside")!;
    const stack = sheet.querySelector(".dabba-stack")!, label = sheet.querySelector<HTMLElement>(".lid-label")!;
    const place = () => {
      if (!label.offsetHeight) return;
      const lip = stack.getBoundingClientRect().top - sheet.getBoundingClientRect().top + inner.scrollTop + RIM;
      root.style.setProperty("--lid", `${label.offsetHeight}px`);
      root.style.setProperty("--lip", `${lip}px`);
      root.style.setProperty("--rest", `${gap.getBoundingClientRect().bottom - root.getBoundingClientRect().top - lip}px`);
    };
    const sizes = new ResizeObserver(place);
    // The column above the slot changes size whenever the message box does.
    for (const el of [root, sheet, label, gap, column.current!]) sizes.observe(el);
    return () => sizes.disconnect();
  }, [page, slot, panel, column]);
}
