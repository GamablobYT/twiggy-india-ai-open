import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminCookie, isAdminCookie } from "@/core/admin";
import { getSettings, saveSettings, settingsInput, settingsView, voiceModes } from "@/core/settings";
import { checkSpeech, speak, SpeechError, transcribe } from "@/core/speech";
import { getDb } from "@/db";
import { settings } from "@/db/tables";
import { freshDb } from "./helpers";

beforeAll(async () => { await freshDb(); });
beforeEach(async () => { await (await getDb()).delete(settings); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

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
    expect(await getSettings()).toMatchObject({ effort: "medium", voice_input: "browser", voice_output: "browser", model: "claude-something-new", order_slowdown: "0.3", weather: "on" });
  });

  it("refuse values and names that don't exist", () => {
    for (const bad of [{ model: "gpt-9" }, { voice_input: "" }, { ANTHROPIC_API_KEY: "x" }]) expect(settingsInput.safeParse(bad).success).toBe(false);
  });

  it("use the browser for voice when a key is missing, and never show a key", async () => {
    vi.stubEnv("GROQ_API_KEY", "gsk-secret");
    vi.stubEnv("SARVAM_API_KEY", "");
    await saveSettings({ voice_input: "groq", voice_output: "sarvam" });
    expect(voiceModes(await getSettings())).toEqual({ input: "groq", output: "browser", backup: "groq" });
    await saveSettings({ voice_input: "browser" });
    expect(voiceModes(await getSettings())).toEqual({ input: "browser", output: "browser", backup: "groq" });
    const view = await settingsView();
    expect(view.keys).toMatchObject({ GROQ_API_KEY: true, SARVAM_API_KEY: false });
    expect(JSON.stringify(view)).not.toContain("gsk-secret");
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
  const recording = new Blob(["sound"], { type: "audio/webm;codecs=opus" }), turbo = { groq_model: "whisper-large-v3-turbo" } as const;
  function answer(...replies: [status: number, body: unknown][]) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubEnv("GROQ_API_KEY", "groq-key");
    vi.stubEnv("SARVAM_API_KEY", "sarvam-key");
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const [status, body] = replies.shift()!;
      return Response.json(body, { status });
    });
    return calls;
  }

  it("sends a recording to Groq, and drops what Whisper invents in silence", async () => {
    const calls = answer([200, { text: " Masala dosa. Yes.", segments: [{ text: " Masala  dosa.", no_speech_prob: 0.01 }, { text: " Yes.", no_speech_prob: 0.9 }] }]);
    expect(await transcribe("groq", recording, "hi-IN", turbo)).toBe("Masala dosa.");
    const form = calls[0]!.init.body as FormData;
    expect([form.get("model"), form.get("language"), (form.get("file") as File).name, (form.get("file") as File).type]).toEqual(["whisper-large-v3-turbo", "hi", "speech.webm", "audio/webm"]);
    expect(String(form.get("prompt"))).not.toMatch(/\b(yes|ok|haan|confirm|order)\b/i);
  });

  it("sends a recording to Sarvam, keeping English words in Hindi speech", async () => {
    const calls = answer([200, { transcript: "एक masala dosa" }]);
    expect(await transcribe("sarvam", recording, "hi-IN", turbo)).toBe("एक masala dosa");
    const form = calls[0]!.init.body as FormData;
    expect([form.get("model"), form.get("language_code"), form.get("mode")]).toEqual(["saaras:v4", "hi-IN", "codemix"]);
    expect(JSON.parse(String(form.get("keyterms"))).length).toBeLessThanOrEqual(50);
  });

  it("gets speech from Sarvam in the language of the text", async () => {
    const calls = answer([200, { audios: [Buffer.from("mp3").toString("base64")] }], [200, { audios: ["AA=="] }]);
    expect(Buffer.from(await speak("Your order is placed.", "simran_enhi_customer")).toString()).toBe("mp3");
    await speak("ऑर्डर हो गया।", "simran_enhi_customer");
    expect(calls.map((c) => JSON.parse(String(c.init.body)))).toMatchObject([{ language_code: "en-IN", speaker: "simran_enhi_customer" }, { language_code: "hi-IN" }]);
  });

  it("reports what a service said, without the key", async () => {
    answer([403, { error: { message: "Invalid API key" } }]);
    await expect(speak("Hello", "simran_enhi_customer")).rejects.toThrow(new SpeechError("Sarvam answered 403: Invalid API key"));
    answer([403, { error: { message: "Invalid API key" } }], [200, { data: [] }]);
    expect(await checkSpeech(await getSettings())).toEqual([
      { name: "Sarvam voice", ok: false, detail: "Sarvam answered 403: Invalid API key" },
      { name: "Groq listening", ok: true, detail: expect.stringContaining("The key works") },
    ]);
  });
});
