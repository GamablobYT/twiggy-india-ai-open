import { groqKey, sarvamKey, type Settings } from "./settings";

// Speech to text with Groq (Whisper) or Sarvam, and text to speech with Sarvam.
// Called from the server, so the keys never reach a browser. No recording is kept.

export const VOICE_LANGUAGES = ["en-IN", "hi-IN"] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];
/** Half a minute of speech is far smaller. */
export const MAX_AUDIO_BYTES = 3_000_000;
export const MAX_SPOKEN = 1000;

/** Spellings to expect. Nothing here may sound like a yes: a model can repeat its hints when it hears only noise. */
const WORDS = [
  "Masala Dosa", "Idli Sambar", "Pav Bhaji", "Vada Pav", "Paneer Tikka", "Paneer Butter Masala", "Chole Bhature", "Dal Makhani", "Veg Thali",
  "Hyderabadi Chicken Biryani", "Chettinad Chicken", "Rogan Josh", "Chicken Kathi Roll", "Hakka Noodles", "Gulab Jamun", "Pani Puri", "Bhel Puri", "Khichdi",
  "Chaat Hub", "Tadka Junction", "Dosa Junction", "Tiffin Express", "Desi Darbar", "Spice House", "Jain", "Bengaluru", "Hyderabad", "Pune",
];

/** Details for the owner. Users get a plain sentence instead. */
export class SpeechError extends Error {}

async function call(service: string, url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }).catch((e: Error) => {
    throw new SpeechError(`${service} did not answer: ${e.message}`);
  });
  if (res.ok) return res;
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  throw new SpeechError(`${service} answered ${res.status}: ${String(body?.error?.message ?? "no reason given").slice(0, 200)}`);
}

function form(audio: Blob, fields: Record<string, string>) {
  const f = new FormData(), type = audio.type.split(";")[0]!;
  f.append("file", new Blob([audio], { type }), `speech.${{ "audio/mp4": "mp4", "audio/mpeg": "mp3", "audio/ogg": "ogg" }[type] ?? "webm"}`);
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
}

async function groq(audio: Blob, language: VoiceLanguage, model: string) {
  const res = await call("Groq", "https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST", headers: { authorization: `Bearer ${groqKey()}` },
    body: form(audio, { model, language: language.slice(0, 2), temperature: "0", response_format: "verbose_json", prompt: `${WORDS.join(", ")}.` }),
  });
  const { text = "", segments } = (await res.json()) as { text?: string; segments?: { text: string; no_speech_prob: number }[] };
  // Whisper makes up words when nobody speaks, and a made-up "yes" could order food.
  return segments ? segments.filter((s) => !(s.no_speech_prob > 0.6)).map((s) => s.text).join("") : text;
}

async function sarvam(audio: Blob, language: VoiceLanguage) {
  const res = await call("Sarvam", "https://api.sarvam.ai/speech-to-text", {
    method: "POST", headers: { "api-subscription-key": sarvamKey()! },
    // "codemix" keeps English words in English letters inside a Hindi sentence.
    body: form(audio, { model: "saaras:v4", language_code: language, mode: language === "hi-IN" ? "codemix" : "transcribe", keyterms: JSON.stringify(WORDS) }),
  });
  return ((await res.json()) as { transcript?: string }).transcript ?? "";
}

/** What was said, or an empty string if nobody spoke. */
export async function transcribe(service: "groq" | "sarvam", audio: Blob, language: VoiceLanguage, s: Pick<Settings, "groq_model">): Promise<string> {
  const text = service === "groq" ? await groq(audio, language, s.groq_model) : await sarvam(audio, language);
  return text.replace(/\s+/g, " ").trim();
}

/** Speech as MP3. */
export async function speak(text: string, voice: Settings["sarvam_voice"]): Promise<Uint8Array<ArrayBuffer>> {
  const res = await call("Sarvam", "https://api.sarvam.ai/text-to-speech", {
    method: "POST", headers: { "api-subscription-key": sarvamKey()!, "content-type": "application/json" },
    body: JSON.stringify({
      text, model: "bulbul:v4-flash", speaker: voice, output_audio_codec: "mp3", speech_sample_rate: 24_000,
      language_code: /\p{Script=Devanagari}/u.test(text) ? "hi-IN" : "en-IN",
    }),
  });
  const [audio] = ((await res.json()) as { audios?: string[] }).audios ?? [];
  if (!audio) throw new SpeechError("Sarvam sent no audio.");
  return new Uint8Array(Buffer.from(audio, "base64"));
}

export type SpeechCheck = { name: string; ok: boolean; detail: string };

/** Tries each service that has a key, without a microphone: Sarvam says a sentence and both write it down. */
export async function checkSpeech(s: Settings): Promise<SpeechCheck[]> {
  const line = "One masala dosa and two idli sambar.";
  const attempt = async (name: string, run: () => Promise<string>): Promise<SpeechCheck> => {
    const started = Date.now();
    try {
      return { name, ok: true, detail: `${await run()} (${((Date.now() - started) / 1000).toFixed(1)} s)` };
    } catch (e) {
      return { name, ok: false, detail: (e as Error).message };
    }
  };
  const checks: SpeechCheck[] = [];
  let sample: Blob | undefined;
  if (sarvamKey()) {
    checks.push(await attempt("Sarvam voice", async () => {
      const audio = await speak(line, s.sarvam_voice);
      sample = new Blob([audio], { type: "audio/mpeg" });
      return `Said "${line}"`;
    }));
  }
  const heard = (service: "groq" | "sarvam") => async () => `Heard "${await transcribe(service, sample!, "en-IN", s)}"`;
  checks.push(...await Promise.all([
    ...(sample ? [attempt("Sarvam listening", heard("sarvam"))] : []),
    ...(groqKey() ? [attempt("Groq listening", sample ? heard("groq") : async () => {
      await call("Groq", "https://api.groq.com/openai/v1/models", { headers: { authorization: `Bearer ${groqKey()}` } });
      return "The key works";
    })] : []),
  ]));
  return checks;
}
