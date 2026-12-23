import { openEar } from "./live-speech";
import type { Settings } from "./settings";
import { noteFailure, call, speakWith } from "./speech";
import { clearUsedUp, keyOf, SERVICE_NAMES, type Service } from "./voice-plan";

export type SpeechCheck = { name: string; ok: boolean; detail: string };

/** Plays a WAV to one service, faster than anyone could say it. */
const hear = (service: Service, file: Uint8Array, s: Settings) => new Promise<string>((resolve, reject) => {
  const ear = openEar([service], s, { onHearing() {}, onPause() {}, onHeard: resolve, onError: reject });
  const bytes = Buffer.from(file), sound = bytes.subarray(bytes.indexOf("data") + 8);
  for (let i = 0; i < sound.length; i += 3_200) ear.hear(sound.subarray(i, i + 3_200));
  ear.finish();
});

/**
 * Tries each service that has a key, without a microphone: ElevenLabs and Sarvam say a sentence, and all three write it down.
 * This also notices credits that ran out or came back.
 */
export async function checkSpeech(s: Settings): Promise<SpeechCheck[]> {
  const line = "One masala dosa and two idli sambar.";
  const attempt = async (service: Service, what: string, run: () => Promise<string>): Promise<SpeechCheck> => {
    const started = Date.now(), name = `${SERVICE_NAMES[service]} ${what}`;
    try {
      return { name, ok: true, detail: `${await run()} (${((Date.now() - started) / 1000).toFixed(1)} s)` };
    } catch (e) {
      if (what === "voice") await noteFailure(service, e); // an ear notes its own
      return { name, ok: false, detail: (e as Error).message };
    }
  };
  let sample: Uint8Array | undefined;
  const services = (list: Service[]) => list.filter(keyOf);
  const voices = await Promise.all(services(["elevenlabs", "sarvam"]).map((service) => attempt(service, "voice", async () => {
    const said = await speakWith(service, line, s, "wav");
    sample ??= said;
    await clearUsedUp(service);
    return `Said "${line}"`;
  })));
  const ears = await Promise.all(services(["sarvam", "elevenlabs", "groq"]).filter((x) => sample || x === "groq").map((service) => attempt(service, "listening", async () => {
    if (sample) return `Heard "${await hear(service, sample, s)}"`;
    await call("groq", "https://api.groq.com/openai/v1/models", { headers: { authorization: `Bearer ${keyOf("groq")}` } });
    return "The key works";
  })));
  return [...voices, ...ears];
}
