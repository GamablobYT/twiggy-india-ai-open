import type { Settings } from "./settings";
import { keyOf, markUsedUp, SERVICE_NAMES, type Service } from "./voice-plan";

// Text to speech with ElevenLabs or Sarvam, and speech to text from a recording with Groq
// (Whisper). Live speech to text is in live-speech.ts.
// Called from the server, so the keys never reach a browser. No recording is kept.

export const MAX_SPOKEN = 1000;

/** Spellings to expect. Nothing here may sound like a yes: a model can repeat its hints when it hears only noise. */
export const WORDS = [
  "Masala Dosa", "Idli Sambar", "Pav Bhaji", "Vada Pav", "Paneer Tikka", "Paneer Butter Masala", "Chole Bhature", "Dal Makhani", "Veg Thali",
  "Hyderabadi Chicken Biryani", "Chettinad Chicken", "Rogan Josh", "Chicken Kathi Roll", "Hakka Noodles", "Gulab Jamun", "Pani Puri", "Bhel Puri", "Khichdi",
  "Chaat Hub", "Tadka Junction", "Dosa Junction", "Tiffin Express", "Desi Darbar", "Spice House", "Jain", "Bengaluru", "Hyderabad", "Pune",
];

/** Details for the owner. Users get a plain sentence instead. */
export class SpeechError extends Error {
  constructor(message: string, readonly usedUp = false) { super(message); }
}

const NO_CREDITS = /^(insufficient_quota_error|insufficient_quota|insufficient_credits|quota_exceeded)$/;
/** Why a service said no. Only a clear "no credits" counts as that, and not "too many requests" or a wrong key. */
export function refusal(service: Service, status: number | undefined, codes: unknown[], message: unknown): SpeechError {
  // ElevenLabs also answers 402 when a plan lacks a feature, so there the code decides.
  const out = codes.some((c) => typeof c === "string" && NO_CREDITS.test(c)) || (service === "sarvam" && status === 402);
  return new SpeechError(`${SERVICE_NAMES[service]} answered ${status ?? codes.find(Boolean) ?? "no"}: ${String(message || "no reason given").slice(0, 200)}`, out);
}

type Trouble = { message?: string; code?: string; type?: string; status?: string };
export async function call(service: Service, url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) }).catch((e: Error) => {
    throw new SpeechError(`${SERVICE_NAMES[service]} did not answer: ${e.message}`);
  });
  if (res.ok) return res;
  const body = (await res.json().catch(() => null)) as { error?: Trouble; detail?: Trouble | string } | null;
  const why = body?.error ?? body?.detail;
  const { message, code, type, status } = typeof why === "object" ? why : { message: why } as Trouble;
  throw refusal(service, res.status, [code, type, status], message);
}

/** 16-bit mono sound at 16,000 samples a second, as a file. */
export function wav(sound: Buffer): Uint8Array<ArrayBuffer> {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + sound.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(16_000, 24); head.writeUInt32LE(32_000, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(sound.length, 40);
  return new Uint8Array(Buffer.concat([head, sound]));
}

/** What was said, or an empty string if nobody spoke. Whisper works out the language by itself. */
export async function transcribe(recording: Uint8Array<ArrayBuffer>, model: string): Promise<string> {
  const ask = async (language?: "en" | "hi") => {
    const form = new FormData();
    form.append("file", new Blob([recording], { type: "audio/wav" }), "speech.wav");
    for (const [k, v] of Object.entries({ model, temperature: "0", response_format: "verbose_json", prompt: `${WORDS.join(", ")}.`, ...(language && { language }) })) form.append(k, v);
    const res = await call("groq", "https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${keyOf("groq")}` }, body: form });
    return (await res.json()) as { text?: string; language?: string; segments?: { text: string; no_speech_prob: number }[] };
  };
  let reply = await ask();
  // It can take a few words of Hindi for Urdu, or an accent for another language. Then it gets one more try with a hint.
  if (reply.language && !/^(english|hindi|en|hi)$/i.test(reply.language)) reply = await ask(/[^\p{Script=Latin}\P{L}]/u.test(reply.text ?? "") ? "hi" : "en");
  const { text = "", segments } = reply;
  // Whisper makes up words when nobody speaks, and a made-up "yes" could order food.
  return (segments ? segments.filter((s) => !(s.no_speech_prob > 0.6)).map((s) => s.text).join("") : text).replace(/\s+/g, " ").trim();
}

type Codec = "mp3" | "wav";
const inHindi = (text: string) => /\p{Script=Devanagari}/u.test(text);

/** Speech as MP3, or as WAV at the rate that speech to text wants. */
export async function speakWith(service: Service, text: string, s: Settings, codec: Codec = "mp3"): Promise<Uint8Array<ArrayBuffer>> {
  if (service === "elevenlabs") {
    const res = await call(service, `https://api.elevenlabs.io/v1/text-to-speech/${s.elevenlabs_voice}?output_format=${codec === "mp3" ? "mp3_44100_64" : "pcm_16000"}`, {
      method: "POST", headers: { "xi-api-key": keyOf(service)!, "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: "eleven_v4_turbo", language_code: inHindi(text) ? "hi" : "en" }),
    });
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new SpeechError("ElevenLabs sent no audio.");
    return codec === "mp3" ? new Uint8Array(audio) : wav(audio);
  }
  const res = await call("sarvam", "https://api.sarvam.ai/text-to-speech", {
    method: "POST", headers: { "api-subscription-key": keyOf("sarvam")!, "content-type": "application/json" },
    body: JSON.stringify({
      text, model: "bulbul:v4-flash", speaker: s.sarvam_voice, output_audio_codec: codec, speech_sample_rate: codec === "mp3" ? 24_000 : 16_000,
      language_code: inHindi(text) ? "hi-IN" : "en-IN",
    }),
  });
  const [audio] = ((await res.json()) as { audios?: string[] }).audios ?? [];
  if (!audio) throw new SpeechError("Sarvam sent no audio.");
  return new Uint8Array(Buffer.from(audio, "base64"));
}

/** For the owner's log. Used-up credits are also remembered, so the next request goes straight to the next service. */
export async function noteFailure(service: Service, e: unknown) {
  console.error(e);
  if (e instanceof SpeechError && e.usedUp) await markUsedUp(service).catch(console.error);
}

/** Tries the services in order. Null if none could, and then the browser's own voice reads it. */
export async function speak(text: string, s: Settings, services: Service[]): Promise<Uint8Array<ArrayBuffer> | null> {
  for (const service of services) {
    try {
      return await speakWith(service, text, s);
    } catch (e) {
      await noteFailure(service, e);
    }
  }
  return null;
}
