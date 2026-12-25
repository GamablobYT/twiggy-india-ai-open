import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { isYes } from "@/agent/consent";
import { serveEar, type LiveMessage } from "@/core/live-speech";
import { getSettings } from "@/core/settings";
import { clearUsedUp, usedUp, type Service } from "@/core/voice-plan";
import { freshDb } from "./helpers";

// Stand-ins for the services, and our own server's side of the browser's connection.
let sarvam: WebSocketServer, elevenlabs: WebSocketServer, ours: WebSocketServer;
const portOf = (s: WebSocketServer) => `ws://127.0.0.1:${(s.address() as AddressInfo).port}`;

beforeAll(async () => { await freshDb(); });
beforeEach(async () => {
  [sarvam, elevenlabs, ours] = [0, 0, 0].map(() => new WebSocketServer({ port: 0, host: "127.0.0.1" })) as [WebSocketServer, WebSocketServer, WebSocketServer];
  await Promise.all([sarvam, elevenlabs, ours].map((s) => once(s, "listening")));
  for (const [name, value] of Object.entries({ SARVAM_LIVE_URL: portOf(sarvam), ELEVENLABS_LIVE_URL: portOf(elevenlabs), SARVAM_API_KEY: "sarvam-key", ELEVENLABS_API_KEY: "eleven-key", GROQ_API_KEY: "groq-key" })) vi.stubEnv(name, value);
  vi.spyOn(console, "error").mockImplementation(() => {});
  await clearUsedUp("sarvam");
  await clearUsedUp("elevenlabs");
});
afterEach(() => {
  for (const s of [sarvam, elevenlabs, ours]) { s.clients.forEach((c) => c.terminate()); s.close(); }
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Reply = (said: string | number, tell: (e: object) => void, close: (code: number) => void) => void;
/** What a service received, and a way to answer. Sound arrives here as its number of bytes, for either service. */
function whenAsked(service: WebSocketServer, reply: Reply) {
  const got = { url: new URL("http://x"), headers: {} as Record<string, unknown>, sound: 0, calls: 0, closed: false };
  service.on("connection", (ws, req) => {
    got.calls++;
    got.url = new URL(req.url!, "http://x");
    got.headers = req.headers;
    ws.on("close", () => { got.closed = true; });
    ws.on("message", (data, binary) => {
      const m = binary ? null : JSON.parse(String(data)) as { event?: string; audio_base_64?: string; commit?: boolean };
      const said = binary ? (data as Buffer).length : m!.event ?? (m!.commit ? "end" : Buffer.from(m!.audio_base_64!, "base64").length);
      if (typeof said === "number") got.sound += said;
      reply(said, (e) => ws.send(JSON.stringify(e)), (code) => ws.close(code));
    });
  });
  return got;
}

/** Speaks as the browser does, and returns every message until the line closes. */
async function speak(pieces: (Buffer | string)[], services: Service[] = ["sarvam"], giveUpMs?: number) {
  const settings = await getSettings();
  ours.once("connection", (ws) => serveEar(ws, services, settings, giveUpMs));
  const browser = new WebSocket(portOf(ours)), heard: LiveMessage[] = [];
  browser.on("message", (m) => heard.push(JSON.parse(String(m))));
  await once(browser, "open");
  for (const p of pieces) browser.send(p);
  await once(browser, "close");
  return heard;
}
const SOUND = Buffer.alloc(3_200);
/** A tenth of a second of a loud tone. */
const VOICE = Buffer.from(Int16Array.from({ length: 1_600 }, (_, i) => 9_000 * Math.sin(i / 8)).buffer);
const times = (n: number, piece: Buffer) => Array.from({ length: n }, () => piece);
const NO_CREDITS = { event: "error", is_fatal: true, code: "insufficient_quota_error", message: "No credits left.", status_code: 402 };

describe("live listening", () => {
  it("shows guesses, then ends with what was really said", async () => {
    const got = whenAsked(sarvam, (_, tell) => {
      if (got.sound < 9_600) return;
      tell({ event: "vad.speech_start" });
      tell({ event: "transcript.partial", text: "Why could spicy" });
      tell({ event: "transcript.final", text: "" }); // a cough
      tell({ event: "transcript.final", text: " Bhai, kuch  spicy " });
    });
    expect(await speak([SOUND, SOUND, SOUND])).toEqual([{ type: "hearing", text: "Why could spicy" }, { type: "heard", text: "Bhai, kuch spicy" }]);
    expect(got.sound).toBe(9_600); // nothing said before the line was open is lost
    expect(got.headers["api-subscription-key"]).toBe("sarvam-key");
    expect(Object.fromEntries(got.url.searchParams)).toMatchObject({ language_code: "auto", mode: "translit", model: "saaras:v4" });
    const terms = JSON.parse(got.url.searchParams.get("keyterms")!) as string[];
    expect(terms.length).toBeLessThanOrEqual(50);
    expect(terms.join()).not.toMatch(/\b(yes|ok|haan|confirm|order)\b/i);
    await vi.waitFor(() => expect(got.closed).toBe(true)); // and we stop paying
  });

  it("does the same with ElevenLabs", async () => {
    const got = whenAsked(elevenlabs, (_, tell) => {
      if (got.sound < 9_600) return;
      tell({ message_type: "session_started", config: {} });
      tell({ message_type: "partial_transcript", text: "One masala \uFFFD" });
      tell({ message_type: "committed_transcript", text: "" });
      tell({ message_type: "committed_transcript", text: "One masala dosa." });
    });
    expect(await speak([SOUND, SOUND, SOUND], ["elevenlabs"])).toEqual([{ type: "hearing", text: "One masala" }, { type: "heard", text: "One masala dosa." }]);
    expect(got.headers["xi-api-key"]).toBe("eleven-key");
    expect(Object.fromEntries(got.url.searchParams)).toMatchObject({ model_id: "scribe_v3_live", commit_strategy: "vad", audio_format: "pcm_16000" });
    expect(got.url.searchParams.getAll("keyterms")).toContain("Masala Dosa");
    expect(got.url.searchParams.has("language_code")).toBe(false); // it works out the language
  });

  it.each([
    ["sarvam", { event: "transcript.partial", text: "Ha kar" }, { event: "transcript.final", text: "Haan, kar do." }],
    ["elevenlabs", { message_type: "partial_transcript", text: "Ha kar" }, { message_type: "committed_transcript", text: "Haan, kar do." }],
  ] as const)("asks %s for the end of the sentence when the user taps, and never uses a guess instead", async (name, guess, final) => {
    whenAsked(name === "sarvam" ? sarvam : elevenlabs, (said, tell) => tell(said === "end" ? final : guess));
    expect((await speak([SOUND, "done"], [name])).at(-1)).toEqual({ type: "heard", text: "Haan, kar do." });
  });

  it("writes Hindi in English letters, whichever service heard it", async () => {
    whenAsked(elevenlabs, (said, tell) => tell(said === "end"
      ? { message_type: "committed_transcript", text: "हाँ, ऑर्डर कर दो।" } : { message_type: "partial_transcript", text: "हाँ, ऑ\uFFFD" }));
    const heard = await speak([SOUND, "done"], ["elevenlabs"]);
    expect(heard).toEqual([{ type: "hearing", text: "haan, o" }, { type: "heard", text: "haan, order kar do." }]);
    expect(isYes((heard.at(-1) as { text: string }).text)).toBe(true);
  });

  it("hears nothing in silence", async () => {
    whenAsked(sarvam, () => {});
    expect(await speak([SOUND], ["sarvam"], 50)).toEqual([{ type: "heard", text: "" }]);
    whenAsked(elevenlabs, (said, tell) => { if (said === "end") tell({ message_type: "committed_transcript", text: "" }); });
    expect(await speak([SOUND, "done"], ["elevenlabs"])).toEqual([{ type: "heard", text: "" }]);
  });

  it("stops at the service too when the user cancels", async () => {
    const got = whenAsked(sarvam, () => {}), settings = await getSettings();
    ours.on("connection", (ws) => serveEar(ws, ["sarvam", "elevenlabs"], settings));
    const browser = new WebSocket(portOf(ours));
    await once(browser, "open");
    browser.send(SOUND);
    await vi.waitFor(() => expect(sarvam.clients.size).toBe(1));
    browser.close();
    await vi.waitFor(() => expect(got.closed).toBe(true));
    expect(elevenlabs.clients.size).toBe(0);
  });
});

describe("when a service can't listen", () => {
  it("gives ElevenLabs the whole sentence when Sarvam's credits run out in the middle, and remembers it", async () => {
    const first = whenAsked(sarvam, (_, tell) => {
      tell({ event: "transcript.partial", text: "One ma" });
      if (first.sound === 6_400) tell(NO_CREDITS);
    });
    const second = whenAsked(elevenlabs, (said, tell) => { if (said === "end") tell({ message_type: "committed_transcript", text: "One masala dosa." }); });
    const heard = await speak([SOUND, SOUND, SOUND, "done"], ["sarvam", "elevenlabs"]);
    expect(heard.at(-1)).toEqual({ type: "heard", text: "One masala dosa." });
    expect(second.sound).toBe(9_600);
    await vi.waitFor(async () => expect(Object.keys(await usedUp())).toEqual(["sarvam"]));
  });

  it("does the same when Sarvam refuses before the line opens", async () => {
    sarvam.options.verifyClient = (_: unknown, done: (ok: boolean, status: number, message: string) => void) => done(false, 402, "Payment Required");
    whenAsked(elevenlabs, (said, tell) => { if (said === "end") tell({ message_type: "committed_transcript", text: "Hi" }); });
    expect(await speak([SOUND, "done"], ["sarvam", "elevenlabs"])).toEqual([{ type: "heard", text: "Hi" }]);
    await vi.waitFor(async () => expect(Object.keys(await usedUp())).toEqual(["sarvam"]));
  });

  it.each([
    ["a refused key", { event: "error", is_fatal: true, code: "invalid_subscription_key", message: "Invalid subscription key.", status_code: 401 }],
    ["too many requests", { event: "error", is_fatal: true, code: "rate_limit_exceeded_error", message: "Slow down.", status_code: 429 }],
    ["a dropped line", null],
  ])("tries the next one after %s, but doesn't call that used up", async (_, error) => {
    whenAsked(sarvam, (_, tell, close) => { if (error) tell(error); else close(1011); });
    whenAsked(elevenlabs, (_, tell) => tell({ message_type: "committed_transcript", text: "Hi" }));
    expect(await speak([SOUND], ["sarvam", "elevenlabs"])).toEqual([{ type: "heard", text: "Hi" }]);
    expect(await usedUp()).toEqual({});
  });

  it("says that it failed when nobody is left, with the reasons only in our log", async () => {
    whenAsked(sarvam, (_, tell) => tell(NO_CREDITS));
    whenAsked(elevenlabs, (_, tell) => tell({ message_type: "quota_exceeded", error: "You have exceeded your usage quota" }));
    expect(await speak([SOUND], ["sarvam", "elevenlabs"])).toEqual([{ type: "failed" }]);
    expect(console.error).toHaveBeenCalledTimes(2);
    await vi.waitFor(async () => expect(Object.keys(await usedUp()).sort()).toEqual(["elevenlabs", "sarvam"]));
  });

  it("lets Groq write down the same sound, ending at the pause", async () => {
    vi.stubEnv("SARVAM_LIVE_URL", "ws://127.0.0.1:1");
    const files: Blob[] = [];
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      files.push((init.body as FormData).get("file") as File);
      return Response.json({ text: "One masala dosa.", language: "english" });
    });
    expect(await speak([SOUND, ...times(5, VOICE), ...times(20, SOUND)], ["sarvam", "groq"])).toEqual([{ type: "writing" }, { type: "heard", text: "One masala dosa." }]);
    const file = Buffer.from(await files[0]!.arrayBuffer());
    expect([file.toString("latin1", 0, 4), file.toString("latin1", 8, 12), file.readUInt32LE(40)]).toEqual(["RIFF", "WAVE", file.length - 44]);
    expect(file.length).toBeGreaterThan(6 * 3_200);
    expect(file.length).toBeLessThan(23 * 3_200); // it didn't wait for the rest of the silence
  });

  it("sends Groq nothing when nobody spoke", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    expect(await speak([...times(5, SOUND), "done"], ["groq"])).toEqual([{ type: "heard", text: "" }]);
    expect(fetched).not.toHaveBeenCalled();
  });
});
