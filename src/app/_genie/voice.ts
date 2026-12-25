import { useEffect, useRef, useState } from "react";
import type { PreviewCard } from "@/agent/events";
import { romanize, soundsHindi } from "@/core/hinglish";
import type { LiveMessage } from "@/core/live-speech";
import type { VoiceModes } from "@/core/voice-plan";
import { closeMic, listenIn, MicTrouble, openMic, trouble, type Ear } from "./microphone";

// Talking to Genie. Our server turns speech into text and replies into speech with the first service
// that works (core/voice-plan.ts), and the browser's own speech features stand in when none does.
// Nobody picks a language: the services work it out.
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
/** People tap while they are still finishing the last word. */
const LAST_WORD_MS = 250;

/** A browser listens for one language only. Indian English also writes down Hindi in English letters, which Genie reads. */
const browserLanguage = () => (navigator.language.startsWith("hi") ? "hi-IN" : "en-IN");
const NOT_WORKING = "Voice isn't working right now. Type instead.";
const SAY_AGAIN = "That didn't come through. Tap the mic and say it again.";
const NOTHING_HEARD = "Didn't catch that. Tap the mic and say it again.";

/** Written text the way it should sound. */
const aloud = (text: string) => text.replace(/\*\*/g, "").replace(/₹\s?([\d,]+)/g, (_, n: string) => `${n.replace(/,/g, "")} rupees`).replace(/\p{Extended_Pictographic}/gu, "").trim();

/** The bill is a picture, so a listener has to hear it before saying yes. */
export const billAloud = (p: PreviewCard) =>
  `${p.items.map((i) => `${i.quantity} ${i.name}${i.added_by ? ` for ${i.added_by}` : ""}`).join(", ")}, from ${p.restaurant}. Total ${p.total} rupees, about ${p.eta_minutes} minutes. ${p.warnings.map((w) => w.replace("the user's", "your")).join(" ")}`;

/** The browser's own speech recognition, which shows the words as they are said. */
function recognize(Recognizer: new () => Recognition, mic: MediaStream, ear: Ear, onHearing: (text: string) => void): Promise<string> {
  // A phone lets only one listener have the microphone.
  if (onPhone()) closeMic(mic);
  return new Promise<string>((resolve, reject) => {
    const r = new Recognizer();
    const unanswered = setTimeout(() => { reject(trouble("silent")); r.abort(); }, ANSWERS_WITHIN_MS);
    r.onaudiostart = () => clearTimeout(unanswered);
    let heard = "", failed = "";
    r.lang = browserLanguage();
    r.interimResults = true;
    r.onresult = (e) => {
      heard = romanize(Array.from(e.results, (alternatives) => alternatives[0]!.transcript).join(" ").replace(/\s+/g, " ").trim());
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

/** Sends sound to our server while the user speaks. The guesses are only shown; the last answer is what counts. */
function hearLive(mic: MediaStream, sound: AudioContext, ear: Ear, onHearing: (text: string) => void, onDone: () => void): Promise<string> {
  const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/api/voice/live`);
  const send = (data: ArrayBuffer | string) => { if (socket.readyState === WebSocket.OPEN) socket.send(data); };
  // The user starts talking at once, so sound waits here until the line is open.
  let waiting: (ArrayBuffer | string)[] | null = [];
  const pass = (data: ArrayBuffer | string) => { if (waiting) waiting.push(data); else send(data); };
  const deaf = listenIn(mic, sound, pass);
  return new Promise<string>((resolve, reject) => {
    deaf.catch(reject);
    socket.onopen = () => { waiting?.forEach(send); waiting = null; };
    socket.onmessage = (e: MessageEvent<string>) => {
      const m = JSON.parse(e.data) as LiveMessage;
      if (m.type === "hearing") onHearing(m.text);
      else if (m.type === "heard") resolve(m.text);
      else if (m.type === "writing") { ear.stop = () => {}; closeMic(mic); onDone(); }
      else reject(new MicTrouble(NOT_WORKING));
    };
    socket.onclose = () => reject(new MicTrouble(NOT_WORKING));
    ear.stop = () => {
      ear.stop = () => {};
      onDone();
      setTimeout(() => { closeMic(mic); pass("done"); }, LAST_WORD_MS);
    };
    ear.cancel = () => resolve("");
  }).finally(() => {
    waiting = null;
    closeMic(mic);
    void deaf.then((stop) => stop(), () => {});
    socket.close();
  });
}

/** One spoken reply. Sentences wait in line, and are fetched while earlier ones are still being read. */
const newMouth = (silent: boolean) => ({ rest: "", waiting: 0, line: Promise.resolve(), afterwards: null as (() => void) | null, silent, fetched: Promise.resolve() as Promise<unknown>, inBrowser: false, hush: () => {}, abort: new AbortController() });
type Mouth = ReturnType<typeof newMouth>;

function speakInBrowser(text: string, mouth: Mouth): Promise<void> {
  if (!("speechSynthesis" in window)) return Promise.resolve();
  return new Promise((done) => {
    const u = new SpeechSynthesisUtterance(text), lang = soundsHindi(text) ? "hi" : "en";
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
  const ear = useRef<Ear>(null);
  const mouth = useRef(newMouth(true));
  const sound = useRef<AudioContext>(null);
  /** Who listens: it changes when the other one lets us down. */
  const listener = useRef(modes.input);
  const callbacks = useRef({ onHearing, onSaid });
  useEffect(() => { callbacks.current = { onHearing, onSaid }; });

  /** `invited` means Genie asked something, so silence is not a mistake worth mentioning. */
  async function listen(invited = false) {
    quiet();
    const mine: Ear = { stop() {}, cancel() {} }, current = () => ear.current === mine;
    const hearing = (text: string) => { if (current()) callbacks.current.onHearing(text); };
    ear.current = mine;
    if (listener.current === "browser" && !recognizer() && modes.canListen) listener.current = "service";
    const Recognizer = listener.current === "browser" ? recognizer() : undefined;
    /** Lets the other one listen from now on, if there is one. */
    const swap = () => {
      if (Recognizer ? !modes.canListen : !recognizer()) return false;
      listener.current = Recognizer ? "service" : "browser";
      return true;
    };
    // Made here, inside the tap: phones keep sound off otherwise.
    if (!Recognizer || modes.output !== "browser") void (sound.current ??= new AudioContext()).resume();
    setMode("asking");
    try {
      if (!Recognizer && !modes.canListen) throw trouble("service");
      const mic = await openMic();
      if (!current()) return closeMic(mic);
      setMode("listening");
      const heard = Recognizer
        ? await recognize(Recognizer, mic, mine, hearing).catch((e) => { if (current()) swap(); throw e; })
        : await hearLive(mic, sound.current!, mine, hearing, () => { if (current()) setMode("writing"); })
          .catch((e) => { throw current() && swap() ? new MicTrouble(SAY_AGAIN) : e; });
      if (!current()) return; // stopped, or replaced by a newer one
      ear.current = null;
      setMode("off");
      const words = /[\p{L}\p{N}]/u.test(heard);
      if (heard && !words) swap(); // Edge can answer just "." to clear speech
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
      setProblem(e instanceof MicTrouble ? e.message : NOT_WORKING);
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

  async function fetchSpeech(text: string, state: Mouth): Promise<AudioBuffer | null> {
    if (state.inBrowser) return null; // one voice for the rest of the reply, and no more waiting
    try {
      const res = await fetch("/api/voice/speak", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }), signal: state.abort.signal });
      if (res.ok) return await sound.current!.decodeAudioData(await res.arrayBuffer());
    } catch { /* the browser's voice reads it instead */ }
    state.inBrowser = true;
    return null;
  }

  function utter(sentence: string) {
    const text = aloud(sentence);
    if (!text) return;
    const state = mouth.current, current = () => state === mouth.current;
    // One at a time, because a service allows only a few at once and a long reply has many sentences.
    const audio = modes.output === "service" ? state.fetched.then(() => fetchSpeech(text, state)) : null;
    if (audio) state.fetched = audio;
    state.waiting++;
    setMode("speaking");
    state.line = state.line.then(async () => {
      const ready = await audio;
      if (current()) await (ready ? play(ready, sound.current!, state) : speakInBrowser(text, state));
    }).catch(() => {}).then(() => {
      if (!--state.waiting && current()) state.afterwards?.();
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
    const next = () => { setMode("off"); if (question) void listen(true); };
    if (mouth.current.waiting) mouth.current.afterwards = next;
    else next();
  }

  useEffect(() => {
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
    mode, problem, listen, quiet, say, flush, finish,
    /** Done talking: send what was heard now instead of waiting for the pause. */
    send: () => ear.current?.stop(),
  };
}
