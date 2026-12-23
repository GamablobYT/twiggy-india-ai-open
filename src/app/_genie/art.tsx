"use client";

import { useEffect, useState, type ReactNode } from "react";

/** The lamp. Smoke rises while Genie is working. */
export function Lamp({ working = false, className = "" }: { working?: boolean; className?: string }) {
  return (
    <svg className={`lamp ${working ? "working" : ""} ${className}`} viewBox="0 0 120 112" aria-hidden="true">
      <g className="smoke" fill="none" strokeLinecap="round">
        <path d="M8 46 C0 36 16 30 9 18 C5 11 12 6 10 0" />
        <path d="M14 44 C10 36 24 32 19 22 C16 15 23 12 21 5" />
      </g>
      <path className="lamp-handle" d="M86 66 C104 54 117 66 109 79 C103 88 88 86 80 82" fill="none" />
      <path className="lamp-body" d="M26 80 C16 74 8 62 4 52 C16 60 28 61 40 60 C54 54 74 54 88 64 C90 82 74 96 56 96 C42 96 32 90 26 80 Z" />
      <path className="lamp-lid" d="M44 57 C48 45 70 45 74 57 C64 53 54 53 44 57 Z" />
      <circle className="lamp-lid" cx="59" cy="43" r="4" />
      <path className="lamp-body" d="M46 95 H68 L76 107 Q76 110 72 110 H42 Q38 110 38 107 Z" />
      <path className="lamp-band" d="M31 74 C46 80 70 80 87 73" fill="none" />
    </svg>
  );
}

export function Arrow() {
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 20V5M5 12l7-7 7 7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function Mic() {
  return <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 11a7 7 0 0 0 14 0M12 18v3" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" /><rect x="8.5" y="2.5" width="7" height="12" rx="3.5" fill="currentColor" /></svg>;
}

/** A small tiffin, for lists and the bar on phones. It moves with the order's status. */
export function MiniDabba({ status }: { status?: string }) {
  return (
    <svg className={`mini ${status?.toLowerCase() ?? "open"}`} viewBox="0 0 48 52" aria-hidden="true">
      <path className="mini-flame" d="M15 52 q-3 -4 0 -7 q3 3 0 7 M24 52 q-3 -4 0 -7 q3 3 0 7 M33 52 q-3 -4 0 -7 q3 3 0 7" />
      <g className="mini-body">
        <path className="mini-handle" d="M8 24 V13 Q8 6 15 6 H33 Q40 6 40 13 V24" fill="none" />
        <path className="mini-grip" d="M18 6 H30" fill="none" />
        <rect className="mini-tier" x="9" y="24" width="30" height="9" rx="2.5" />
        <rect className="mini-tier" x="9" y="35" width="30" height="9" rx="2.5" />
        <g className="mini-lid"><path className="mini-tier" d="M7 22 Q7 16 24 16 Q41 16 41 22 Z" /><circle cx="24" cy="14.5" r="2.6" /></g>
      </g>
    </svg>
  );
}

/**
 * Genie is cooking. Pressure builds, the whistle jumps on its spring and lets off
 * steam, then the cooker settles and starts again. It settles for good before it leaves.
 */
export function Cooker({ on, children }: { on: boolean; children?: ReactNode }) {
  const [here, setHere] = useState(on);
  useEffect(() => {
    const timer = setTimeout(() => setHere(on), on ? 0 : 600);
    return () => clearTimeout(timer);
  }, [on]);
  if (!on && !here) return null;
  return (
    <div className={`cooking ${on ? "" : "done"}`}>
      <svg viewBox="0 0 132 124" aria-hidden="true">
        <g className="fumes"><circle cx="66" cy="30" r="7" /><circle cx="66" cy="30" r="9" /><circle cx="66" cy="30" r="6" /><circle cx="66" cy="30" r="10" /><circle cx="66" cy="30" r="7" /></g>
        <g className="gas"><path d="M44 120 q-6 -7 0 -14 q6 7 0 14" /><path d="M58 121 q-7 -8 0 -16 q7 8 0 16" /><path d="M74 121 q-7 -8 0 -16 q7 8 0 16" /><path d="M88 120 q-6 -7 0 -14 q6 7 0 14" /></g>
        <g className="pot">
          <path className="spring" d="M66 52 L60 49.5 L72 46.5 L60 43.5 L72 40.5 L66 38" />
          <g className="whistle"><rect x="57" y="25" width="18" height="13" rx="4" /><rect x="61" y="19" width="10" height="8" rx="3" /></g>
          <path className="pot-grip" d="M100 63 H124 Q129 63 129 68 Q129 73 124 73 H100 Z" />
          <path className="pot-grip" d="M32 70 H22 Q18 70 18 74 Q18 78 22 78 H32 Z" />
          <path className="pot-body" d="M30 66 H102 V92 Q102 105 89 105 H43 Q30 105 30 92 Z" />
          <path className="pot-shine" d="M39 72 V91 Q39 96 43 98" />
          <path className="pot-lid" d="M27 66 Q27 52 66 52 Q105 52 105 66 Q105 69 102 69 H30 Q27 69 27 66 Z" />
          <circle className="gauge" cx="86" cy="60" r="3.4" />
        </g>
      </svg>
      {children}
    </div>
  );
}
