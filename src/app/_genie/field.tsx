import { useId, useLayoutEffect, useRef, useState, type FormEvent, type InputHTMLAttributes } from "react";
import type { Rule } from "@/core/rules";

type Box = HTMLInputElement & HTMLTextAreaElement;
type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "defaultValue" | "onChange"> & {
  label: string;
  /** What is wrong with the value, or "". */
  rule: Rule;
  /** Mistakes worth pointing out while typing. The rest wait until the user leaves the field. */
  early?: (value: string) => boolean;
  /** Leave out to let the field keep its own value. */
  value?: string; onValue?: (value: string) => void; initial?: string;
  money?: boolean; rows?: number; hint?: string;
};

export const firstInvalid = (form: HTMLFormElement | null) => form?.querySelector<HTMLElement>("input:invalid, textarea:invalid");

/** A labelled input that says what is wrong under itself. The browser won't submit the form until it is fixed. */
export function Field({ label, rule, early, value, onValue, initial = "", money, rows, hint, ...rest }: Props) {
  const [own, setOwn] = useState(initial);
  const [left, setLeft] = useState(false);
  const box = useRef<Box>(null);
  const id = useId();
  const current = value ?? own;
  const problem = rule(current);
  const shown = problem && (left || early?.(current)) ? problem : "";
  useLayoutEffect(() => box.current?.setCustomValidity(problem), [problem]);

  const Tag = (rows ? "textarea" : "input") as "input";
  const input = (
    <Tag
      {...rest} {...(rows ? { rows } : {})} id={id} ref={box} value={current}
      aria-invalid={shown ? true : undefined} aria-describedby={shown || hint ? `${id}-note` : undefined}
      onChange={(e) => (onValue ?? setOwn)(e.target.value)}
      onBlur={() => setLeft(current !== initial || left)}
      onInvalid={(e: FormEvent<HTMLElement>) => {
        e.preventDefault(); // our own message replaces the browser's bubble
        setLeft(true);
        // Later, because the tab it is on may have to open first.
        if (box.current === firstInvalid(box.current!.form)) setTimeout(() => box.current?.focus());
      }}
    />
  );
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {money ? <span className="money">{input}</span> : input}
      {shown ? <p className="problem" id={`${id}-note`} role="alert">{shown}</p> : hint && <p className="hint" id={`${id}-note`}>{hint}</p>}
    </div>
  );
}
