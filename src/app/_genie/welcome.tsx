"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "./api";
import { Lamp } from "./art";
import { Dabba, Tier } from "./dabba";
import { checkAddress, checkBudget, checkCurrentPassword, checkEmail, checkName, checkNewPassword } from "@/core/rules";
import { Field } from "./field";
import { allergenName, DIET_NAMES, ProfileFields, tasteFrom, tasteToProfile } from "./profile-fields";

/** Signing up has two steps: `signup` asks who you are, then `tastes` asks what you eat. */
type Mode = "guest" | "signup" | "tastes" | "login";
const BUTTON: Record<Mode, string> = { guest: "Start ordering", signup: "Continue", tastes: "Create account", login: "Log in" };
const INTRO: Record<Mode, [title: string, lead: string]> = {
  login: ["Tell Genie what you're craving", "It finds a dish that fits your diet, allergies and budget, and orders only when you say yes."],
  guest: ["What do you eat?", "You're ordering as a guest. Genie sticks to these limits, and you can add an email later to keep your orders and chat."],
  signup: ["Create your account", "Your orders, chat and food limits stay with you on every device."],
  tastes: ["What do you eat?", "Genie never picks a dish that breaks your diet or allergies. You can change all of this later in your profile."],
};

export function Welcome() {
  const [mode, setMode] = useState<Mode>("login");
  const [taste, setTaste] = useState(tasteFrom());
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const signingUp = mode === "signup" || mode === "tastes";

  const moved = useRef(false);
  function go(next: Mode, problem = "") {
    moved.current = true;
    setMode(next);
    setError(problem);
  }
  // A new step starts at its title, for screen readers and for phones that were scrolled down.
  useEffect(() => {
    if (!moved.current) return;
    title.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
  }, [mode]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (mode === "signup") return go("tastes");
    const form = new FormData(e.currentTarget);
    const login = { email: form.get("email"), password: form.get("password") };
    const tastes = tasteToProfile(taste);
    setBusy(true);
    setError("");
    try {
      if (mode === "login") await api("POST", "/api/auth/login", login);
      // The account is only made here, so nobody gets one before saying what they are allergic to.
      else if (mode === "tastes") await api("POST", "/api/auth/signup", { ...tastes, ...login, name: String(form.get("name")).trim(), address: address.trim() || undefined });
      else await api("POST", "/api/auth/guest", tastes);
      window.location.reload();
    } catch (err) {
      const { message, code } = err as Error & { code?: string };
      if (code === "EMAIL_TAKEN") go("signup", `${message} Log in, or use another email.`);
      else setError(message);
      setBusy(false);
    }
  }

  const budget = taste.budget && !checkBudget(taste.budget) ? `₹${Number(taste.budget).toLocaleString("en-IN")}` : "";
  const avoid = [...taste.allergens.map(allergenName), ...(taste.other.trim() ? [taste.other.trim()] : [])];
  return (
    <div className="genie welcome">
      <main>
        <p className="brand"><Lamp />Twiggy Genie</p>
        {signingUp && <p className="step-of" data-step={mode === "signup" ? 1 : 2}><i /><i />Step {mode === "signup" ? 1 : 2} of 2</p>}
        <h1 ref={title} tabIndex={-1}>{INTRO[mode][0]}</h1>
        <p className="lead">{INTRO[mode][1]}</p>
        <form onSubmit={submit}>
          {/* Stays in the page during step 2, so nothing typed is lost and password managers can save it. */}
          {signingUp && (
            <div className="fields" hidden={mode !== "signup"}>
              <Field label="Name" name="name" autoComplete="name" rule={checkName} />
              <Field label="Email" name="email" type="email" autoComplete="email" rule={checkEmail} />
              <Field label="Password" name="password" type="password" autoComplete="new-password" rule={checkNewPassword} hint="8 characters or more." />
            </div>
          )}
          {mode === "login" && (
            <div className="pair">
              <Field label="Email" name="email" type="email" autoComplete="email" rule={checkEmail} />
              <Field label="Password" name="password" type="password" autoComplete="current-password" rule={checkCurrentPassword} />
            </div>
          )}
          {(mode === "guest" || mode === "tastes") && <ProfileFields value={taste} onChange={setTaste} withCity />}
          {mode === "tastes" && (
            <Field
              label="Delivery address" autoComplete="street-address" value={address} onValue={setAddress}
              rule={(v) => (v.trim() ? checkAddress(v) : "")} hint={`Leave empty to use the centre of ${taste.city} for now.`}
            />
          )}
          {error && <p className="problem" role="alert">{error}</p>}
          <div className="next">
            {mode === "tastes" && <button type="button" className="quiet" disabled={busy} onClick={() => go("signup")}>Back</button>}
            <button className="primary" disabled={busy}>{busy ? "One moment…" : BUTTON[mode]}</button>
          </div>
          {mode === "login" && (
            <div className="new-here">
              <p>New here?</p>
              <button type="button" className="outline" onClick={() => go("signup")}>Create an account</button>
              <button type="button" className="outline" onClick={() => go("guest")}>Continue as a guest</button>
            </div>
          )}
          {(mode === "guest" || mode === "signup") && (
            <p className="switch">
              <button type="button" onClick={() => go("login")}>Log in</button>
              {mode === "guest" && <button type="button" onClick={() => go("signup")}>Create an account</button>}
              {mode === "signup" && <button type="button" onClick={() => go("guest")}>Continue as a guest</button>}
            </p>
          )}
        </form>
      </main>
      <aside className="panel" aria-hidden="true">
        <Dabba stage="closed" city={taste.city} count={budget || "₹"}>
          <Tier><b>{DIET_NAMES[taste.diet]}</b></Tier>
          <Tier><b>{avoid.length ? `No ${avoid.join(", ").toLowerCase()}` : "No allergies"}</b></Tier>
          <Tier><b>{budget ? `Around ${budget}` : "Any budget"}</b></Tier>
        </Dabba>
        <Lamp working className="big" />
      </aside>
    </div>
  );
}
