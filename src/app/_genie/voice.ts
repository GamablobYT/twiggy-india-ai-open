import { useEffect, useRef, useState } from "react";
import type { PreviewCard } from "@/agent/events";
import type { VoiceModes } from "@/core/settings";
import { closeMic, MicTrouble, openMic, record, trouble, type Ear } from "./microphone";

// Talking to Genie. Speech becomes text in the browser, or on our server with Groq or Sarvam,
// and replies are read by the browser or by Sarvam. The owner picks which in .env or the dev panel.
// What was heard goes through the same send() as typing, so the same yes check applies to it.

interface Recognition {
  lang: string; interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  onaudiostart: (() => void) | null;
  start(track?: MediaStreamTrack): void; stop(): void; abort(): void;
}
type Speech = { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
/** Opera and Brave have the feature but nothing behind it: it listens and never answers. */
const recognizer = () => (/\bOPR\//.test(navigator.userAgent) || "brave" in navigator ? undefined : (window as Speech).SpeechRecognition ?? (window as Speech).webkitSpeechRecognition);
const onPhone = () => /Android|iPhone|iPad/.test(navigator.userAgent);
const ANSWERS_WITHIN_MS = 5_000;

export const LANGUAGES = { "en-IN": "English", "hi-IN": "हिंदी" } as const;
export type Language = keyof typeof LANGUAGES;
const REMEMBERED = "genie-voice-language";
const NOTHING_HEARD = "Didn't catch that. Tap the mic and say it again.";

/** Written text the way it should sound. */
const aloud = (text: string) => text.replace(/\*\*/g, "").replace(/₹\s?([\d,]+)/g, (_, n: string) => `${n.replace(/,/g, "")} rupees`).replace(/\p{Extended_Pictographic}/gu, "").trim();

/** The bill is a picture, so a listener has to hear it before saying yes. */
export const billAloud = (p: PreviewCard) =>
  `${p.items.map((i) => `${i.quantity} ${i.name}${i.added_by ? ` for ${i.added_by}` : ""}`).join(", ")}, from ${p.restaurant}. Total ${p.total} rupees, about ${p.eta_minutes} minutes. ${p.warnings.map((w) => w.replace("the user's", "your")).join(" ")}`;

/** The browser's own speech recognition, which shows the words as they are said. */
function recognize(Recognizer: new () => Recognition, mic: MediaStream, lang: Language, ear: Ear, onHearing: (text: string) => void): Promise<string> {
  // A phone lets only one listener have the microphone.
  if (onPhone()) closeMic(mic);
  return new Promise<string>((resolve, reject) => {
    const r = new Recognizer();
    const unanswered = setTimeout(() => { reject(trouble("silent")); r.abort(); }, ANSWERS_WITHIN_MS);
    r.onaudiostart = () => clearTimeout(unanswered);
    let heard = "", failed = "";
    r.lang = lang;
    r.interimResults = true;
    r.onresult = (e) => {
      heard = Array.from(e.results, (alternatives) => alternatives[0]!.transcript).join(" ").replace(/\s+/g, " ").trim();
      onHearing(heard);
    };
    r.onerror = (e) => { failed = e.error; };
    r.onend = () => {
      clearTimeout(unanswered);
      if (!failed) return resolve(heard);
      if (failed === "no-speech" || failed === "aborted") return resolve("");
      reject(trouble(failed === "not-allowed" ? "blocked" : failed === "audio-capture" ? "missing" : "silent"));
    };
    ear.stop = () => r.stop();
    ear.cancel = () => r.abort();
    // Without this, Chrome listens to the system's default microphone, which may not be the one the user allowed.
    r.start(mic.getAudioTracks()[0]);
  }).finally(() => closeMic(mic));
}

async function transcribed(recording: Blob, lang: Language, ear: Ear): Promise<string> {
  const abort = new AbortController();
  ear.stop = () => {};
  ear.cancel = () => abort.abort();
  const res = await fetch(`/api/voice/hear?language=${lang}`, { method: "POST", headers: { "content-type": recording.type }, body: recording, signal: abort.signal });
  const reply = (await res.json().catch(() => null)) as { text?: string; error?: { message: string } } | null;
  if (!res.ok || !reply) throw new MicTrouble(reply?.error?.message ?? "Voice isn't working right now. Type instead.");
  return reply.text ?? "";
}

/** One spoken reply. Sentences wait in line, and are fetched while earlier ones are still being read. */
const newMouth = (silent: boolean) => ({ rest: "", waiting: 0, line: Promise.resolve(), then: null as (() => void) | null, silent, hush: () => {}, abort: new AbortController() });
type Mouth = ReturnType<typeof newMouth>;

function speakInBrowser(text: string, mouth: Mouth): Promise<void> {
  if (!("speechSynthesis" in window)) return Promise.resolve();
  return new Promise((done) => {
    const u = new SpeechSynthesisUtterance(text), lang = /\p{Script=Devanagari}/u.test(text) ? "hi" : "en";
    const voices = speechSynthesis.getVoices().filter((v) => v.lang.startsWith(lang));
    u.lang = `${lang}-IN`;
    u.voice = voices.find((v) => v.lang.replace("_", "-") === u.lang) ?? voices[0] ?? null;
    u.onend = u.onerror = () => done();
    // Holds on to `u` too: Chrome drops an utterance that nobody does.
    mouth.hush = () => { speechSynthesis.cancel(); u.onend?.({} as SpeechSynthesisEvent); };
    speechSynthesis.speak(u);
  });
}

function play(audio: AudioBuffer, sound: AudioContext, mouth: Mouth): Promise<void> {
  return new Promise((done) => {
    const source = sound.createBufferSource();
    source.buffer = audio;
    source.connect(sound.destination);
    source.onended = () => done();
    mouth.hush = () => source.stop();
    source.start();
  });
}

export function useVoice({ modes, onHearing, onSaid }: { modes: VoiceModes; onHearing: (text: string) => void; onSaid: (text: string) => void }) {
  const [mode, setMode] = useState<"off" | "asking" | "listening" | "writing" | "speaking">("off");
  const [problem, setProblem] = useState("");
  const [language, setLanguage] = useState<Language>("en-IN");
  const ear = useRef<Ear>(null);
  const mouth = useRef(newMouth(true));
  const sound = useRef<AudioContext>(null);
  /** The browser's speech service let us down, so the backup listens from now on. */
  const useBackup = useRef(false);
  const callbacks = useRef({ onHearing, onSaid });
  useEffect(() => { callbacks.current = { onHearing, onSaid }; });

  /** `invited` means Genie asked something, so silence is not a mistake worth mentioning. */
  async function listen(lang = language, invited = false) {
    quiet();
    const mine: Ear = { stop() {}, cancel() {} }, current = () => ear.current === mine;
    ear.current = mine;
    const Recognizer = modes.input === "browser" && !useBackup.current ? recognizer() : undefined;
    // Made here, inside the tap: phones keep sound off otherwise.
    if (!Recognizer || modes.output !== "browser") void (sound.current ??= new AudioContext()).resume();
    setMode("asking");
    try {
      if (!Recognizer && modes.input === "browser" && !modes.backup) throw trouble("service");
      const mic = await openMic();
      if (!current()) return closeMic(mic);
      setMode("listening");
      let heard = "";
      if (Recognizer) {
        heard = await recognize(Recognizer, mic, lang, mine, (text) => { if (current()) callbacks.current.onHearing(text); })
          .catch((e) => { if (modes.backup) useBackup.current = true; throw e; });
      } else {
        const recording = await record(mic, sound.current!, mine);
        if (!current()) return;
        if (recording) {
          setMode("writing");
          heard = await transcribed(recording, lang, mine);
        }
      }
      if (!current()) return; // stopped, or replaced by a newer one
      ear.current = null;
      setMode("off");
      const words = /[\p{L}\p{N}]/u.test(heard);
      if (heard && !words && modes.backup) useBackup.current = true; // Edge can answer just "." to clear speech
      if (words) {
        mouth.current.silent = false;
        return callbacks.current.onSaid(heard);
      }
      callbacks.current.onHearing("");
      if (!invited) setProblem(NOTHING_HEARD);
    } catch (e) {
      if (!current()) return;
      ear.current = null;
      setMode("off");
      callbacks.current.onHearing("");
      setProblem(e instanceof MicTrouble ? e.message : "Voice isn't working right now. Type instead.");
    }
  }

  /** Stops both listening and talking, and sends nothing. The rest of the reply stays silent too. */
  function quiet() {
    const listening = ear.current, talking = mouth.current;
    ear.current = null;
    mouth.current = newMouth(true);
    listening?.cancel();
    talking.abort.abort();
    talking.hush();
    setMode("off");
    setProblem("");
  }

  async function fetchSpeech(text: string, signal: AbortSignal): Promise<AudioBuffer | null> {
    try {
      const res = await fetch("/api/voice/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal });
      return res.ok ? await sound.current!.decodeAudioData(await res.arrayBuffer()) : null;
    } catch {
      return null; // the browser's voice reads it instead
    }
  }

  function utter(sentence: string) {
    const text = aloud(sentence);
    if (!text) return;
    const state = mouth.current, current = () => state === mouth.current;
    const audio = modes.output === "sarvam" ? fetchSpeech(text, state.abort.signal) : null;
    state.waiting++;
    setMode("speaking");
    state.line = state.line.then(async () => {
      const ready = await audio;
      if (current()) await (ready ? play(ready, sound.current!, state) : speakInBrowser(text, state));
    }).catch(() => {}).then(() => {
      if (!--state.waiting && current()) state.then?.();
    });
  }

  /** Reads out whole sentences and keeps the unfinished one for later. */
  function say(text: string) {
    if (mouth.current.silent) return;
    const parts = (mouth.current.rest + text).split(/(?<=[.!?।])\s+|\n+/);
    mouth.current.rest = parts.pop()!;
    parts.forEach(utter);
  }

  function flush() {
    const { rest } = mouth.current;
    mouth.current.rest = "";
    utter(rest);
  }

  /** Call when the reply is complete. If it was a question, the mic opens again once it has been read out. */
  function finish(question: boolean) {
    if (mouth.current.silent) return;
    flush();
    const next = () => { setMode("off"); if (question) void listen(language, true); };
    if (mouth.current.waiting) mouth.current.then = next;
    else next();
  }

  useEffect(() => {
    const saved = localStorage.getItem(REMEMBERED);
    if (saved && saved in LANGUAGES) setLanguage(saved as Language);
    return () => {
      const listening = ear.current;
      ear.current = null;
      listening?.cancel();
      mouth.current.hush();
      mouth.current = newMouth(true);
      void sound.current?.close();
      sound.current = null;
    };
  }, []);

  return {
    mode, problem, language, listen, quiet, say, flush, finish,
    /** Done talking: send what was heard now instead of waiting for the pause. */
    send: () => ear.current?.stop(),
    switchTo(next: Language) {
      localStorage.setItem(REMEMBERED, next);
      setLanguage(next);
      void listen(next);
    },
  };
}
