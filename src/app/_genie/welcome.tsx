"use client";

import { useState, type FormEvent } from "react";
import { api } from "./api";
import { Lamp } from "./art";
import { Dabba, Tier } from "./dabba";
import { checkAddress, checkBudget, checkCurrentPassword, checkEmail, checkName, checkNewPassword } from "@/core/rules";
import { Field } from "./field";
import { allergenName, DIET_NAMES, ProfileFields, tasteFrom, tasteToProfile } from "./profile-fields";

type Mode = "guest" | "signup" | "login";
const BUTTON: Record<Mode, string> = { guest: "Start ordering", signup: "Create account", login: "Log in" };

export function Welcome() {
  const [mode, setMode] = useState<Mode>("guest");
  const [taste, setTaste] = useState(tasteFrom());
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const login = { email: form.get("email"), password: form.get("password") };
    const typed = (field: string) => String(form.get(field) ?? "").trim() || undefined;
    setBusy(true);
    setError("");
    try {
      await api("POST", `/api/auth/${mode}`, mode === "login" ? login : { ...tasteToProfile(taste), name: typed("name"), address: typed("address"), ...(mode === "signup" ? login : {}) });
      window.location.reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const budget = taste.budget && !checkBudget(taste.budget) ? `₹${Number(taste.budget).toLocaleString("en-IN")}` : "";
  const avoid = [...taste.allergens.map(allergenName), ...(taste.other.trim() ? [taste.other.trim()] : [])];
  return (
    <div className="genie welcome">
      <main>
        <p className="brand"><Lamp />Twiggy Genie</p>
        <h1>Tell Genie what you're craving</h1>
        <p className="lead">It finds a dish that fits your diet, allergies and budget, and orders only when you say yes.</p>
        <form onSubmit={submit}>
          {mode !== "login" && <ProfileFields value={taste} onChange={setTaste} withCity />}
          {mode === "signup" && <>
            <Field label="Name" name="name" autoComplete="name" rule={checkName} />
            <Field label="Delivery address" name="address" autoComplete="street-address" rule={(v) => (v.trim() ? checkAddress(v) : "")} hint={`Leave empty to use the centre of ${taste.city} for now.`} />
          </>}
          {mode !== "guest" && (
            <div className="pair">
              <Field label="Email" name="email" type="email" autoComplete="email" rule={checkEmail} />
              <Field
                key={mode} label="Password" name="password" type="password" autoComplete={mode === "signup" ? "new-password" : "current-password"}
                rule={mode === "signup" ? checkNewPassword : checkCurrentPassword} hint={mode === "signup" ? "8 characters or more." : undefined}
              />
            </div>
          )}
          {error && <p className="problem" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{busy ? "One moment…" : BUTTON[mode]}</button>
          <p className="switch">
            {mode !== "guest" && <button type="button" onClick={() => setMode("guest")}>Try it as a guest</button>}
            {mode !== "signup" && <button type="button" onClick={() => setMode("signup")}>Create an account</button>}
            {mode !== "login" && <button type="button" onClick={() => setMode("login")}>Log in</button>}
          </p>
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
