"use client";

import { useState } from "react";
import type { SettingsView } from "@/core/settings";
import type { SpeechCheck } from "@/core/speech";

const LABEL: Record<string, string> = {
  model: "Claude model", effort: "Reasoning level", voice_input: "Voice in", voice_output: "Voice out",
  groq_model: "Groq model", sarvam_voice: "Sarvam voice", order_slowdown: "Order time (1 is about a minute)", weather: "Weather ideas",
};
const SERVICE: Record<string, string> = { browser: "the browser", groq: "Groq", sarvam: "Sarvam" };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message ?? "That didn't work.");
  return data;
}

export function Settings({ initial }: { initial: SettingsView }) {
  const [view, setView] = useState(initial);
  const [note, setNote] = useState("");
  const [checks, setChecks] = useState<SpeechCheck[]>();
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setNote("");
    try { setNote(await work()); } catch (e) { setNote((e as Error).message); } finally { setBusy(false); }
  }
  const change = (name: string, value: string) => run(async () => {
    setView(await call<SettingsView>("PATCH", "/api/admin/settings", { [name]: value || null }));
    return `Saved: ${LABEL[name]}. Genie uses it from the next message. Reload Genie's page after changing voice.`;
  });
  const check = () => run(async () => {
    setChecks((await call<{ checks: SpeechCheck[] }>("POST", "/api/admin/check")).checks);
    return "";
  });

  const missing = Object.entries(view.keys).filter(([, set]) => !set).map(([name]) => name);
  const wants = (name: string) => view.settings.find((s) => s.name === name)!;
  const fellBack = (["input", "output"] as const).filter((way) => {
    const s = wants(`voice_${way}`);
    return (s.chosen ?? s.from_env) !== view.voice[way];
  });

  return (
    <section className="settings">
      <h2>Settings for everyone</h2>
      <form onSubmit={(e) => e.preventDefault()}>
        {view.settings.map((s) => (
          <label key={s.name}>{LABEL[s.name]}
            <select value={s.chosen ?? ""} disabled={busy} onChange={(e) => change(s.name, e.target.value)}>
              <option value="">{s.from_env} ({s.env})</option>
              {s.options.map((o) => <option key={o}>{o}</option>)}
            </select>
          </label>
        ))}
      </form>
      <p className="note">Genie listens with {SERVICE[view.voice.input]}{view.voice.input === "browser" && (view.voice.backup ? `, or ${SERVICE[view.voice.backup]} where the browser can't (Opera, Firefox)` : ". Opera and Firefox need a Groq or Sarvam key for that")}, and talks with {SERVICE[view.voice.output]}. The first choice in each list is the value from .env.</p>
      {fellBack.length > 0 && <p className="why">A key is missing, so Genie uses the browser for voice {fellBack.map((w) => (w === "input" ? "in" : "out")).join(" and ")}.</p>}
      {missing.length > 0 && <p className="note">Not set: {missing.join(", ")}. Keys go in .env, or in the host&apos;s environment settings.</p>}
      {!view.has_password && <p className="why">ADMIN_PASSWORD is not set, so this page is open on this computer and doesn&apos;t exist when deployed.</p>}
      <p>
        <button className="main" onClick={check} disabled={busy || (!view.keys.GROQ_API_KEY && !view.keys.SARVAM_API_KEY)}>Check voice keys</button>
        {view.has_password && <> <button onClick={() => run(async () => { await call("DELETE", "/api/admin/session"); location.reload(); return ""; })}>Log out</button></>}
      </p>
      {note && <p className="note" role="status">{note}</p>}
      {checks?.map((c) => <p key={c.name} className={c.ok ? "good" : "why"}><b>{c.name}:</b> {c.detail}</p>)}
    </section>
  );
}

export function DevLogin() {
  const [error, setError] = useState("");
  return (
    <div className="dev"><main>
      <h1>Twiggy dev console</h1>
      <form onSubmit={async (e) => {
        e.preventDefault();
        setError("");
        try {
          await call("POST", "/api/admin/session", { password: new FormData(e.currentTarget).get("password") });
          location.reload();
        } catch (e) { setError((e as Error).message); }
      }}>
        <label>Admin password<input name="password" type="password" required maxLength={200} autoComplete="current-password" autoFocus /></label>
        <button className="main">Open</button>
      </form>
      {error && <p className="why" role="alert">{error}</p>}
    </main></div>
  );
}
