"use client";

import { useState, type FormEvent } from "react";
import { api } from "./api";
import { Lamp } from "./art";
import { Dabba, Tier } from "./dabba";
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
    const name = String(form.get("name") ?? "").trim() || undefined;
    setBusy(true);
    setError("");
    try {
      await api("POST", `/api/auth/${mode}`, mode === "login" ? login : { ...tasteToProfile(taste), name, ...(mode === "signup" ? login : {}) });
      window.location.reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  const avoid = [...taste.allergens.map(allergenName), ...(taste.other.trim() ? [taste.other.trim()] : [])];
  return (
    <div className="genie welcome">
      <main>
        <p className="brand"><Lamp />Twiggy Genie</p>
        <h1>Tell Genie what you're craving</h1>
        <p className="lead">It finds a dish that fits your diet, allergies and budget, and orders only when you say yes.</p>
        <form onSubmit={submit}>
          {mode !== "login" && <ProfileFields value={taste} onChange={setTaste} />}
          {mode === "signup" && <label className="field">Name<input name="name" autoComplete="name" maxLength={80} /></label>}
          {mode !== "guest" && (
            <div className="pair">
              <label className="field">Email<input name="email" type="email" autoComplete="email" required /></label>
              <label className="field">Password<input name="password" type="password" minLength={mode === "signup" ? 8 : undefined} autoComplete={mode === "signup" ? "new-password" : "current-password"} required /></label>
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
        <Dabba stage="closed" city={taste.city} count={taste.budget ? `₹${taste.budget}` : "₹"}>
          <Tier><b>{DIET_NAMES[taste.diet]}</b></Tier>
          <Tier><b>{avoid.length ? `No ${avoid.join(", ").toLowerCase()}` : "No allergies"}</b></Tier>
          <Tier><b>{taste.budget ? `Around ₹${Number(taste.budget).toLocaleString("en-IN")}` : "Any budget"}</b></Tier>
        </Dabba>
        <Lamp working className="big" />
      </aside>
    </div>
  );
}
