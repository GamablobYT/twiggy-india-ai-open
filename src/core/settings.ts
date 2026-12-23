import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { settings as table } from "@/db/tables";
import { AppError } from "./errors";

// What the owner can change without a new deployment. Each setting starts from its
// line in .env, and a choice made in the dev panel wins over that. API keys are only
// ever read from the environment: the panel shows whether one is set, never the key.

const DEFINED = {
  model: { env: "GENIE_MODEL", options: ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"] },
  effort: { env: "GENIE_EFFORT", options: ["medium", "low", "high"] },
  voice_input: { env: "VOICE_INPUT", options: ["browser", "groq", "sarvam"] },
  voice_output: { env: "VOICE_OUTPUT", options: ["browser", "sarvam"] },
  groq_model: { env: "GROQ_MODEL", options: ["whisper-large-v3-turbo", "whisper-large-v3"] },
  sarvam_voice: { env: "SARVAM_VOICE", options: ["ishita_enhi_customer", "simran_enhi_customer", "sunny_enhi_customer", "shubh_enhi_ads"] },
  order_slowdown: { env: "SIM_SLOWDOWN", options: ["1", "0.2", "0.5", "2", "5"] },
  weather: { env: "WEATHER", options: ["on", "off"] },
} as const satisfies Record<string, { env: string; options: readonly [string, ...string[]] }>; // the first option is the default

type Name = keyof typeof DEFINED;
export type Settings = { [K in Name]: (typeof DEFINED)[K]["options"][number] };
const NAMES = Object.keys(DEFINED) as Name[];
/** In .env these may be something the panel doesn't offer, such as another Claude model or speed. */
const FREE: Partial<Record<Name, (value: string) => boolean>> = {
  model: (v) => v.startsWith("claude-"),
  order_slowdown: (v) => Number(v) >= 0 && Number(v) <= 100,
};

const isOption = (name: Name, value: string | undefined): value is string => (DEFINED[name].options as readonly string[]).includes(value ?? "");

function fromEnv(name: Name): string {
  const value = process.env[DEFINED[name].env]?.trim();
  return value && (isOption(name, value) || FREE[name]?.(value)) ? value : DEFINED[name].options[0];
}

async function chosen(): Promise<Partial<Record<Name, string>>> {
  const rows = await (await getDb()).select().from(table);
  return Object.fromEntries(rows.filter((r) => r.name in DEFINED && isOption(r.name as Name, r.value)).map((r) => [r.name, r.value]));
}

/** Read again for every use, so a change counts at once on every server. */
export async function getSettings(): Promise<Settings> {
  const picked = await chosen();
  return Object.fromEntries(NAMES.map((n) => [n, picked[n] ?? fromEnv(n)])) as Settings;
}

export const groqKey = () => process.env.GROQ_API_KEY?.trim() || null;
export const sarvamKey = () => process.env.SARVAM_API_KEY?.trim() || null;

/**
 * How voice really works right now: a service without its key falls back to the browser.
 * `backup` does the listening in browsers that have no speech service, such as Opera and Firefox.
 */
export function voiceModes(s: Settings) {
  const input = (s.voice_input === "groq" && groqKey()) || (s.voice_input === "sarvam" && sarvamKey()) ? s.voice_input : "browser";
  return { input, output: s.voice_output === "sarvam" && sarvamKey() ? s.voice_output : "browser", backup: groqKey() ? "groq" : sarvamKey() ? "sarvam" : null } as const;
}
export type VoiceModes = ReturnType<typeof voiceModes>;

/** Null goes back to .env. */
export const settingsInput = z.strictObject(
  Object.fromEntries(NAMES.map((n) => [n, z.enum(DEFINED[n].options).nullable().optional()])) as unknown as { [K in Name]: z.ZodOptional<z.ZodNullable<z.ZodType<Settings[K]>>> },
);

export async function saveSettings(changes: z.output<typeof settingsInput>) {
  const entries = Object.entries(changes).filter(([, v]) => v !== undefined);
  if (!entries.length) throw new AppError("INVALID_INPUT", "Send at least one setting to change.");
  const db = await getDb();
  for (const [name, value] of entries) {
    if (value === null) await db.delete(table).where(eq(table.name, name));
    else await db.insert(table).values({ name, value: value! }).onConflictDoUpdate({ target: table.name, set: { value: value! } });
  }
  return settingsView();
}

/** For the dev panel. */
export async function settingsView() {
  const picked = await chosen();
  return {
    settings: NAMES.map((name) => ({ name, env: DEFINED[name].env, options: DEFINED[name].options as readonly string[], from_env: fromEnv(name), chosen: picked[name] ?? null })),
    voice: voiceModes(await getSettings()),
    keys: { ANTHROPIC_API_KEY: Boolean(process.env.ANTHROPIC_API_KEY), GROQ_API_KEY: Boolean(groqKey()), SARVAM_API_KEY: Boolean(sarvamKey()) },
    has_password: Boolean(process.env.ADMIN_PASSWORD?.trim()),
  };
}
export type SettingsView = Awaited<ReturnType<typeof settingsView>>;
