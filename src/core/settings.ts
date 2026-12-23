import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { settings as table } from "@/db/tables";
import { AppError } from "./errors";
import { keyOf, usedUp, voicePlan } from "./voice-plan";

// What the owner can change without a new deployment. Each setting starts from its
// line in .env, and a choice made in the dev panel wins over that. API keys are only
// ever read from the environment: the panel shows whether one is set, never the key.

const DEFINED = {
  model: { env: "GENIE_MODEL", options: ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"] },
  effort: { env: "GENIE_EFFORT", options: ["medium", "low", "high"] },
  voice_input: { env: "VOICE_INPUT", options: ["auto", "sarvam", "elevenlabs", "groq", "browser"] },
  voice_output: { env: "VOICE_OUTPUT", options: ["auto", "elevenlabs", "sarvam", "browser"] },
  groq_model: { env: "GROQ_MODEL", options: ["whisper-large-v3-turbo", "whisper-large-v3"] },
  sarvam_voice: { env: "SARVAM_VOICE", options: ["ishita_enhi_customer", "simran_enhi_customer", "sunny_enhi_customer", "shubh_enhi_ads"] },
  /** Kavya, an Indian voice, then Maisie and Jade. ElevenLabs says that voices of this kind stay; its older built-in ones end on 31 December 2026. */
  elevenlabs_voice: { env: "ELEVENLABS_VOICE", options: ["O0HDGZKCNpSHnOXD6aq6", "QtY3JBOUKEB5xzrRfOKc", "g7LVvkPWALzPxOQbF6OE"] },
  order_slowdown: { env: "SIM_SLOWDOWN", options: ["1", "0.2", "0.5", "2", "5"] },
  weather: { env: "WEATHER", options: ["on", "off"] },
} as const satisfies Record<string, { env: string; options: readonly [string, ...string[]] }>; // the first option is the default

type Name = keyof typeof DEFINED;
export type Settings = { [K in Name]: (typeof DEFINED)[K]["options"][number] };
const NAMES = Object.keys(DEFINED) as Name[];
/** In .env these may be something the panel doesn't offer, such as another Claude model, voice or speed. */
const FREE: Partial<Record<Name, (value: string) => boolean>> = {
  model: (v) => v.startsWith("claude-"),
  elevenlabs_voice: (v) => /^[A-Za-z0-9]{20}$/.test(v),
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
  const [picked, { listen, talk, modes }, out] = await Promise.all([chosen(), getSettings().then(voicePlan), usedUp()]);
  return {
    settings: NAMES.map((name) => ({ name, env: DEFINED[name].env, options: DEFINED[name].options as readonly string[], from_env: fromEnv(name), chosen: picked[name] ?? null })),
    /** The browser comes after the services, unless it was picked to go first. */
    voice: { listen, talk, browser_first: modes.input === "browser", used_up: out },
    keys: { ANTHROPIC_API_KEY: Boolean(process.env.ANTHROPIC_API_KEY), SARVAM_API_KEY: Boolean(keyOf("sarvam")), ELEVENLABS_API_KEY: Boolean(keyOf("elevenlabs")), GROQ_API_KEY: Boolean(keyOf("groq")) },
    has_password: Boolean(process.env.ADMIN_PASSWORD?.trim()),
  };
}
export type SettingsView = Awaited<ReturnType<typeof settingsView>>;
