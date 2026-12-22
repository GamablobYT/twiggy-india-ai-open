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
