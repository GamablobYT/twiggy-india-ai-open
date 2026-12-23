import { createHash } from "node:crypto";
import { inArray } from "drizzle-orm";
import { getDb } from "@/db";
import { settings as table } from "@/db/tables";
import type { Settings } from "./settings";

// Which speech services to use, and in what order. The first one that works is used. One
// without a key, or whose credits have run out, is left out. The browser always comes last.

const KEYS = { sarvam: "SARVAM_API_KEY", elevenlabs: "ELEVENLABS_API_KEY", groq: "GROQ_API_KEY" };
export type Service = keyof typeof KEYS;
export const SERVICE_NAMES: Record<Service, string> = { sarvam: "Sarvam", elevenlabs: "ElevenLabs", groq: "Groq" };
const SERVICES = Object.keys(KEYS) as Service[];
const LISTENING: Service[] = ["sarvam", "elevenlabs", "groq"];
const TALKING: Service[] = ["elevenlabs", "sarvam"];

export const keyOf = (service: Service) => process.env[KEYS[service]]?.trim() || null;

// Used-up credits are remembered in the settings table, because servers on Vercel share nothing else.
// Sarvam's credits are bought once, so it stays out until its key changes or a check in the dev panel
// works again. The others get new credits by themselves, so they are tried again a day later.
const TRY_AGAIN_MS = 24 * 3_600_000;
const row = (service: Service) => `used_up:${service}`;
/** Tells a new key from the old one without saving either. */
const fingerprint = (service: Service) => createHash("sha256").update(keyOf(service) ?? "").digest("hex").slice(0, 12);

/** When each service's credits ran out, for those that are still out. */
export async function usedUp(now = Date.now()): Promise<Partial<Record<Service, string>>> {
  const rows = await (await getDb()).select().from(table).where(inArray(table.name, SERVICES.map(row)));
  return Object.fromEntries(SERVICES.flatMap((service) => {
    const [print, at = ""] = rows.find((r) => r.name === row(service))?.value.split(" ") ?? [];
    const out = print === fingerprint(service) && (service === "sarvam" || now - Date.parse(at) < TRY_AGAIN_MS);
    return out ? [[service, at]] : [];
  }));
}

export async function markUsedUp(service: Service, now = new Date()) {
  const value = `${fingerprint(service)} ${now.toISOString()}`;
  await (await getDb()).insert(table).values({ name: row(service), value }).onConflictDoUpdate({ target: table.name, set: { value } });
}

export async function clearUsedUp(service: Service) {
  await (await getDb()).delete(table).where(inArray(table.name, [row(service)]));
}

/** A service that the owner picked goes first, and the others still stand in for it. */
export async function voicePlan(s: Settings) {
  const out = await usedUp();
  const inOrder = (order: Service[], first: string) =>
    [...order.filter((x) => x === first), ...order.filter((x) => x !== first)].filter((x) => keyOf(x) && !out[x]);
  const listen = inOrder(LISTENING, s.voice_input), talk = s.voice_output === "browser" ? [] : inOrder(TALKING, s.voice_output);
  return {
    listen, talk,
    /** What the page needs to know. `canListen` helps browsers that have no speech service, such as Opera and Firefox. */
    modes: {
      input: s.voice_input !== "browser" && listen.length ? "service" : "browser",
      output: talk.length ? "service" : "browser",
      canListen: listen.length > 0,
    } as { input: "service" | "browser"; output: "service" | "browser"; canListen: boolean },
  };
}
export type VoiceModes = Awaited<ReturnType<typeof voicePlan>>["modes"];
