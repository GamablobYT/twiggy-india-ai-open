import WebSocket, { type RawData } from "ws";
import { romanize } from "./hinglish";
import type { Settings } from "./settings";
import { noteFailure, refusal, SpeechError, transcribe, wav, WORDS } from "./speech";
import { keyOf, SERVICE_NAMES, type Service } from "./voice-plan";

// Live speech to text. The browser sends sound to our server, which passes it on, because a
// key opens the whole account and must never reach a browser. If one service fails or has no
// credits left, the next one gets everything said so far, so the user never has to repeat it.
// Every service works out the language by itself, so Hindi, English and a mix of both all work.
// Hindi is always written in English letters. Sarvam does that itself, and romanize() does it for the others.

/** 16-bit mono sound, 16,000 samples a second. */
const BYTES_PER_SECOND = 32_000;
const PAUSE_MS = 1_300, GIVE_UP_MS = 7_000, LONGEST_MS = 60_000, CONNECTS_WITHIN_MS = 4_000, ANSWERS_WITHIN_MS = 8_000;

type LineEvents = {
  onReady: () => void;
  onSpeech: () => void;
  /** A guess at the sentence so far. For showing only: with Hindi it is often wrong until the end. */
  onHearing: (text: string) => void;
  /** The user stopped talking, and the text is still to come. */
  onPause: () => void;
  /** What was really said, or an empty string if nobody spoke. */
  onHeard: (text: string) => void;
  onError: (e: SpeechError) => void;
};
/** One service listening to one thing someone says. It ends at a pause, or after `finish()`. */
type Line = { hear: (sound: Buffer) => void; finish: () => void; stop: () => void };

/** What a message from a service means to us. `over` means that no more text will come. */
type Said = { speech?: boolean; hearing?: string; heard?: string; over?: boolean; failed?: SpeechError };
type Dialect = { url: string; headers: Record<string, string>; sound: (piece: Buffer) => Buffer | string; end: string; read: (message: Record<string, unknown>, finishing: boolean) => Said };

const DIALECTS: Record<"sarvam" | "elevenlabs", () => Dialect> = {
  sarvam: () => ({
    url: `${process.env.SARVAM_LIVE_URL || "wss://api.sarvam.ai/speech-to-text-realtime/ws"}?${new URLSearchParams({
      language_code: "auto", model: "saaras:v4", stream_type: "fast", sample_rate: "16000", encoding: "linear16",
      silence_duration_ms: String(PAUSE_MS), keyterms: JSON.stringify(WORDS),
      mode: "translit", // any language in English letters
    })}`,
    headers: { "api-subscription-key": keyOf("sarvam")! },
    sound: (piece) => piece,
    end: '{"event":"end"}',
    read: (m) => {
      if (m.event === "vad.speech_start") return { speech: true };
      if (m.event === "transcript.partial") return { hearing: String(m.text ?? "") };
      if (m.event === "transcript.final") return { heard: String(m.text ?? "") };
      if (m.event === "session.end") return { over: true };
      if (m.event === "error" && m.is_fatal) return { failed: refusal("sarvam", m.status_code as number | undefined, [m.code], m.message) };
      return {};
    },
  }),
  elevenlabs: () => ({
    url: `${process.env.ELEVENLABS_LIVE_URL || "wss://api.elevenlabs.io/v1/speech-to-text/realtime"}?${new URLSearchParams([
      ["model_id", "scribe_v3_live"], ["audio_format", "pcm_16000"], ["commit_strategy", "vad"], ["vad_silence_threshold_secs", String(PAUSE_MS / 1000)],
      ...WORDS.map((w) => ["keyterms", w]),
    ])}`,
    headers: { "xi-api-key": keyOf("elevenlabs")! },
    sound: (piece) => JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: piece.toString("base64"), commit: false, sample_rate: 16_000 }),
    end: JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16_000 }),
    read: (m, finishing) => {
      if (m.message_type === "partial_transcript") return { hearing: String(m.text ?? "").replace(/\uFFFD/g, "").trimEnd() }; // a guess can end in half a Hindi letter
      if (m.message_type === "committed_transcript") return { heard: String(m.text ?? ""), over: finishing };
      if (m.message_type === "insufficient_audio_activity") return { over: true };
      if (typeof m.error === "string") return { failed: refusal("elevenlabs", undefined, [m.message_type], m.error) };
      return {};
    },
  }),
};

function socketLine(service: "sarvam" | "elevenlabs", on: LineEvents): Line {
  const { url, headers, sound, end, read } = DIALECTS[service]();
  const socket = new WebSocket(url, { headers, handshakeTimeout: CONNECTS_WITHIN_MS });
  let waiting: Buffer[] | null = [], finishing = false;
  const fail = (why: string) => on.onError(new SpeechError(`${SERVICE_NAMES[service]} ${why}`));

  socket.on("open", () => {
    waiting?.forEach((piece) => socket.send(sound(piece)));
    waiting = null;
    if (finishing) socket.send(end);
    on.onReady();
  });
  socket.on("message", (raw) => {
    let said: Said;
    try { said = read(JSON.parse(String(raw)), finishing); } catch { return; }
    if (said.failed) return on.onError(said.failed);
    if (said.speech || said.hearing) on.onSpeech();
    if (said.hearing) on.onHearing(said.hearing);
    const heard = said.heard?.replace(/\s+/g, " ").trim();
    if (heard || said.over) on.onHeard(heard ?? "");
  });
  socket.on("unexpected-response", (_, res) => {
    let body = "";
    res.on("data", (d: Buffer) => { if (body.length < 5_000) body += d; });
    res.on("end", () => {
      let why: { error?: { code?: string; message?: string }; detail?: { code?: string; status?: string; message?: string } } = {};
      try { why = JSON.parse(body); } catch { /* not every refusal has a reason */ }
      on.onError(refusal(service, res.statusCode, [why.error?.code, why.detail?.code, why.detail?.status], why.error?.message ?? why.detail?.message));
    });
  });
  socket.on("error", (e) => fail(`did not answer: ${e.message}`));
  socket.on("close", (code) => fail(`hung up (${code}).`));

  return {
    hear: (piece) => { if (waiting) waiting.push(piece); else if (socket.readyState === WebSocket.OPEN) socket.send(sound(piece)); },
    finish() {
      finishing = true;
      if (socket.readyState === WebSocket.OPEN) socket.send(end);
    },
    stop() {
      if (socket.readyState === WebSocket.OPEN) socket.close();
      else socket.terminate();
    },
  };
}

/** Groq has no live service. This collects sound until a pause, and then sends it as one recording. */
function recordingLine(model: string, on: LineEvents): Line {
  const WINDOW = BYTES_PER_SECOND * 0.06, sound: Buffer[] = [];
  let rest: Buffer = Buffer.alloc(0), spoke = false, quietMs = 0, room = 1, sent = false;
  queueMicrotask(on.onReady);

  function send() {
    if (sent) return;
    sent = true;
    if (!spoke) return on.onHeard("");
    on.onPause();
    transcribe(wav(Buffer.concat(sound)), model).then(on.onHeard, on.onError);
  }
  return {
    // Time is counted in sound, not on a clock, so it also works on what an earlier service has already missed.
    hear(piece) {
      if (sent) return;
      sound.push(piece);
      rest = Buffer.concat([rest, piece]);
      for (; rest.length >= WINDOW && !sent; rest = rest.subarray(WINDOW)) {
        let sum = 0;
        for (let i = 0; i < WINDOW; i += 2) sum += (rest.readInt16LE(i) / 32_768) ** 2;
        const loudness = Math.sqrt(sum / (WINDOW / 2));
        room = Math.min(room * 1.01, Math.max(loudness, 0.001)); // the quietest it has been lately
        if (loudness > Math.min(0.05, Math.max(0.01, room * 3))) { if (!spoke) on.onSpeech(); spoke = true; quietMs = 0; }
        else if (spoke && (quietMs += 60) > PAUSE_MS) send();
      }
    },
    finish: send,
    stop() { sent = true; },
  };
}

export type EarEvents = Pick<LineEvents, "onHearing" | "onPause" | "onHeard"> & { onError: (last?: SpeechError) => void };

/** Listens to one thing someone says with the first service that works. Exactly one of onHeard and onError comes, once. */
export function openEar(services: Service[], s: Settings, on: EarEvents, giveUpMs = GIVE_UP_MS) {
  const sound: Buffer[] = [], left = [...services];
  let line: Line | undefined, received = 0, done = false, finishing = false, spoke = false;
  let quiet: NodeJS.Timeout | undefined, answer: NodeJS.Timeout | undefined;
  let expectAnswer = () => {};
  const longest = setTimeout(finish, LONGEST_MS);

  function end(tell?: () => void) {
    if (done) return;
    done = true;
    for (const t of [quiet, answer, longest]) clearTimeout(t);
    line?.stop();
    tell?.();
  }

  function next(last?: SpeechError) {
    const service = left.shift();
    if (!service) return end(() => on.onError(last));
    let over = false;
    /** An old line can still say something after the next one took over. */
    const live = <A extends unknown[]>(f: (...a: A) => void) => (...a: A) => { if (!over && !done) f(...a); };
    expectAnswer = () => {
      clearTimeout(answer);
      answer = setTimeout(() => events.onError(new SpeechError(`${SERVICE_NAMES[service]} did not finish the sentence.`)), ANSWERS_WITHIN_MS);
    };
    const events: LineEvents = {
      onReady: live(() => { if (!spoke && !finishing) quiet = setTimeout(() => end(() => on.onHeard("")), giveUpMs); }),
      onSpeech: live(() => { spoke = true; clearTimeout(quiet); }),
      onHearing: live((text) => on.onHearing(romanize(text))),
      onPause: live(() => { finishing = true; expectAnswer(); on.onPause(); }),
      onHeard: live((text) => end(() => on.onHeard(romanize(text)))),
      onError: live((e) => {
        over = true;
        clearTimeout(quiet);
        clearTimeout(answer);
        line?.stop();
        void noteFailure(service, e);
        next(e);
      }),
    };
    const mine = line = service === "groq" ? recordingLine(s.groq_model, events) : socketLine(service, events);
    for (const piece of sound) mine.hear(piece);
    if (finishing && !over) { expectAnswer(); mine.finish(); }
  }

  function finish() {
    if (done || finishing) return;
    finishing = true;
    clearTimeout(quiet);
    expectAnswer();
    line?.finish();
  }

  next();
  return {
    hear(piece: Buffer) {
      received += piece.length;
      if (done || finishing) return;
      // Nobody can speak faster than time passes. This stops a page that sends more than it should.
      if (received > BYTES_PER_SECOND * (LONGEST_MS / 1000 + 5)) return finish();
      sound.push(piece);
      line?.hear(piece);
    },
    finish,
    stop: () => end(),
  };
}

export type LiveMessage = { type: "hearing" | "heard"; text: string } | { type: "writing" | "failed" };

/** Connects one browser to one ear. The browser sends sound, then "done" if the user taps before the pause. */
export function serveEar(browser: WebSocket, services: Service[], s: Settings, giveUpMs?: number) {
  const tell = (m: LiveMessage, last = false) => {
    if (browser.readyState !== WebSocket.OPEN) return;
    browser.send(JSON.stringify(m));
    if (last) browser.close(1000);
  };
  const ear = openEar(services, s, {
    onHearing: (text) => tell({ type: "hearing", text }),
    onPause: () => tell({ type: "writing" }),
    onHeard: (text) => tell({ type: "heard", text }, true),
    onError: () => tell({ type: "failed" }, true),
  }, giveUpMs);
  browser.on("message", (data: RawData, isBinary) => {
    if (isBinary) ear.hear(data as Buffer);
    else if (String(data) === "done") ear.finish();
  });
  browser.on("close", ear.stop);
  browser.on("error", ear.stop);
}
