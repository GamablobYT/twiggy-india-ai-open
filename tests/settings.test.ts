import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminCookie, isAdminCookie } from "@/core/admin";
import { getSettings, saveSettings, settingsInput, settingsView } from "@/core/settings";
import { speak, speakWith, SpeechError, transcribe } from "@/core/speech";
import { checkSpeech } from "@/core/speech-check";
import { markUsedUp, usedUp, voicePlan } from "@/core/voice-plan";
import { getDb } from "@/db";
import { settings } from "@/db/tables";
import { freshDb } from "./helpers";

beforeAll(async () => { await freshDb(); });
beforeEach(async () => { await (await getDb()).delete(settings); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("settings", () => {
  it("come from .env until the owner chooses something else, and go back when they undo it", async () => {
    vi.stubEnv("GENIE_MODEL", "claude-sonnet-5-6");
    expect((await getSettings()).model).toBe("claude-sonnet-5-6");
    await saveSettings({ model: "claude-haiku-5-5", effort: "low" });
    await saveSettings({ model: "claude-opus-5-6" });
    expect(await getSettings()).toMatchObject({ model: "claude-opus-5-6", effort: "low" });
    await saveSettings({ model: null });
    expect(await getSettings()).toMatchObject({ model: "claude-sonnet-5-6", effort: "low" });
  });

  it("ignore a mistake in .env or in the database, but take any Claude model and speed from .env", async () => {
    for (const [name, value] of Object.entries({ GENIE_EFFORT: "huge", VOICE_INPUT: "alexa", GENIE_MODEL: "claude-something-new", SIM_SLOWDOWN: "0.3", WEATHER: "" })) vi.stubEnv(name, value);
    await (await getDb()).insert(settings).values([{ name: "voice_output", value: "radio" }, { name: "old_setting", value: "x" }]);
    expect(await getSettings()).toMatchObject({ effort: "medium", voice_input: "auto", voice_output: "auto", model: "claude-something-new", order_slowdown: "0.3", weather: "on" });
  });

  it("refuse values and names that don't exist", () => {
    for (const bad of [{ model: "gpt-9" }, { voice_input: "" }, { ANTHROPIC_API_KEY: "x" }]) expect(settingsInput.safeParse(bad).success).toBe(false);
  });
});

describe("the order of voice services", () => {
  const keys = (set: Record<string, string>) => { for (const k of ["SARVAM_API_KEY", "ELEVENLABS_API_KEY", "GROQ_API_KEY"]) vi.stubEnv(k, set[k] ?? ""); };
  const ALL = { SARVAM_API_KEY: "s-secret", ELEVENLABS_API_KEY: "e-secret", GROQ_API_KEY: "g-secret" };
  const plan = async () => voicePlan(await getSettings());

  it("is Sarvam, ElevenLabs, Groq to listen, and ElevenLabs, Sarvam to talk, with only the keys that are set", async () => {
    keys(ALL);
    expect(await plan()).toEqual({ listen: ["sarvam", "elevenlabs", "groq"], talk: ["elevenlabs", "sarvam"], modes: { input: "service", output: "service", canListen: true } });
    keys({ GROQ_API_KEY: "g" });
    expect(await plan()).toEqual({ listen: ["groq"], talk: [], modes: { input: "service", output: "browser", canListen: true } });
    keys({});
    expect(await plan()).toEqual({ listen: [], talk: [], modes: { input: "browser", output: "browser", canListen: false } });
  });

  it("starts with the owner's choice, and keeps the others behind it", async () => {
    keys(ALL);
    await saveSettings({ voice_input: "groq", voice_output: "sarvam" });
    expect(await plan()).toMatchObject({ listen: ["groq", "sarvam", "elevenlabs"], talk: ["sarvam", "elevenlabs"] });
    await saveSettings({ voice_input: "browser", voice_output: "browser" });
    expect(await plan()).toMatchObject({ talk: [], modes: { input: "browser", output: "browser", canListen: true } });
  });

  it("leaves out Sarvam for good once its credits are gone, and the others for a day, until the key changes", async () => {
    keys(ALL);
    const now = Date.parse("2026-12-24T10:00:00Z"), day = 24 * 3_600_000;
    await markUsedUp("sarvam", new Date(now));
    await markUsedUp("elevenlabs", new Date(now));
    expect(await usedUp(now + day - 1)).toEqual({ sarvam: "2026-12-24T10:00:00.000Z", elevenlabs: "2026-12-24T10:00:00.000Z" });
    expect(Object.keys(await usedUp(now + 400 * day))).toEqual(["sarvam"]);
    vi.stubEnv("SARVAM_API_KEY", "a-new-account");
    expect(await usedUp(now + day)).toEqual({});
  });

  it("is shown in the panel, but never a key", async () => {
    keys({ ...ALL, GROQ_API_KEY: "" });
    await markUsedUp("sarvam");
    const view = await settingsView();
    expect(view.keys).toMatchObject({ GROQ_API_KEY: false, SARVAM_API_KEY: true, ELEVENLABS_API_KEY: true });
    expect(view.voice).toMatchObject({ listen: ["elevenlabs"], talk: ["elevenlabs"], browser_first: false, used_up: { sarvam: expect.any(String) } });
    expect(view.settings.some((s) => s.name.startsWith("used_up"))).toBe(false);
    expect(JSON.stringify([view, await (await getDb()).select().from(settings)])).not.toContain("-secret");
  });
});

it("the admin cookie works until it expires, is changed, or the password is", () => {
  const cookie = adminCookie("correct horse", 1_000);
  expect(isAdminCookie(cookie, "correct horse", 2_000)).toBe(true);
  expect(isAdminCookie(cookie, "another password", 2_000)).toBe(false);
  expect(isAdminCookie(cookie, "correct horse", 1_000 + 13 * 3_600_000)).toBe(false);
  expect(isAdminCookie(cookie.replace(/^\d+/, "99999999999999"), "correct horse", 2_000)).toBe(false);
  for (const junk of [undefined, "", ".", "1.2"]) expect(isAdminCookie(junk, "correct horse", 0)).toBe(false);
});

describe("speech services", () => {
  const recording = new Uint8Array(Buffer.from("sound"));
  function answer(...replies: [status: number, body: unknown][]) {
    const calls: { url: string; init: RequestInit }[] = [];
    for (const k of ["GROQ", "SARVAM", "ELEVENLABS"]) vi.stubEnv(`${k}_API_KEY`, `${k.toLowerCase()}-key`);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const [status, body] = replies.shift()!;
      return body instanceof Uint8Array ? new Response(new Uint8Array(body), { status }) : Response.json(body, { status });
    });
    return calls;
  }
  const NO_CREDITS: [number, unknown] = [402, { detail: { type: "payment_required", code: "insufficient_credits", message: "Not enough credits." } }];
  const SARVAM_SPOKE: [number, unknown] = [200, { audios: [Buffer.from("mp3").toString("base64")] }];

  it("sends a recording to Groq, and drops what Whisper invents in silence", async () => {
    const calls = answer([200, { text: " Masala dosa. Yes.", segments: [{ text: " Masala  dosa.", no_speech_prob: 0.01 }, { text: " Yes.", no_speech_prob: 0.9 }] }]);
    expect(await transcribe(recording, "whisper-large-v3-turbo")).toBe("Masala dosa.");
    const form = calls[0]!.init.body as FormData;
    expect([form.get("model"), (form.get("file") as File).name]).toEqual(["whisper-large-v3-turbo", "speech.wav"]);
    expect(String(form.get("prompt"))).not.toMatch(/\b(yes|ok|haan|confirm|order)\b/i);
  });

  it("lets Whisper find the language, and corrects it when it hears neither Hindi nor English", async () => {
    const calls = answer([200, { text: "ایک مسالہ ڈوسا", language: "urdu" }], [200, { text: "एक मसाला डोसा", language: "hindi" }], [200, { text: "Un masala dosa", language: "french" }], [200, { text: "One masala dosa", language: "english" }]);
    expect(await transcribe(recording, "whisper-large-v3")).toBe("एक मसाला डोसा");
    expect(await transcribe(recording, "whisper-large-v3")).toBe("One masala dosa");
    expect(calls.map((c) => (c.init.body as FormData).get("language"))).toEqual([null, "hi", null, "en"]);
  });

  it("gets speech in the language of the text", async () => {
    const s = await getSettings(), calls = answer(...[1, 2, 3].map((): [number, Buffer] => [200, Buffer.from("mp3")]), SARVAM_SPOKE, SARVAM_SPOKE, SARVAM_SPOKE);
    for (const service of ["elevenlabs", "sarvam"] as const) {
      expect(Buffer.from(await speakWith(service, "Your order is placed.", s)).toString()).toBe("mp3");
      await speakWith(service, "ऑर्डर हो गया।", s);
      await speakWith(service, "Order place ho gaya hai.", s);
    }
    expect(calls.map((c) => JSON.parse(String(c.init.body)).language_code)).toEqual(["en", "hi", "hi", "en-IN", "hi-IN", "hi-IN"]);
    expect(calls[0]!.url).toContain(`/v1/text-to-speech/${s.elevenlabs_voice}?`);
  });

  it("talks with Sarvam when ElevenLabs has no credits, and remembers it", async () => {
    const s = await getSettings();
    answer(NO_CREDITS, SARVAM_SPOKE);
    expect(Buffer.from((await speak("Hello", s, ["elevenlabs", "sarvam"]))!).toString()).toBe("mp3");
    expect((await voicePlan(s)).talk).toEqual(["sarvam"]);
  });

  it("doesn't take a wrong key, a busy service or a voice outside the plan for used-up credits", async () => {
    const s = await getSettings();
    answer([401, { detail: { code: "unauthorized", status: "invalid_api_key", message: "Invalid API key" } }], [429, { detail: { code: "concurrent_limit_exceeded" } }], [402, { detail: { type: "payment_required", code: "paid_plan_required" } }]);
    for (let i = 0; i < 3; i++) expect(await speak("Hello", s, ["elevenlabs"])).toBeNull();
    expect(await usedUp()).toEqual({});
  });

  it("reports what each service said when the owner checks the keys, and lets one with new credits back in", async () => {
    answer();
    await markUsedUp("sarvam");
    vi.stubEnv("ELEVENLABS_API_KEY", "");
    vi.stubEnv("SARVAM_LIVE_URL", "ws://127.0.0.1:1");
    vi.stubGlobal("fetch", async (url: string) => (url.includes("sarvam") ? Response.json({ audios: ["AAAA"] }) : Response.json({ error: { message: "Invalid API key" } }, { status: 401 })));
    expect(await checkSpeech(await getSettings())).toEqual([
      { name: "Sarvam voice", ok: true, detail: expect.stringContaining("Said") },
      { name: "Sarvam listening", ok: false, detail: expect.stringContaining("Sarvam did not answer") },
      { name: "Groq listening", ok: true, detail: 'Heard "" (0.0 s)' },
    ]);
    expect(await usedUp()).toEqual({});
    await expect(speakWith("elevenlabs", "Hi", await getSettings())).rejects.toThrow(new SpeechError("ElevenLabs answered 401: Invalid API key"));
  });
});
