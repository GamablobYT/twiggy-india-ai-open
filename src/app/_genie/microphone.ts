// Asking for the microphone, and recording one thing the user says.

/** A problem the user can do something about. */
export class MicTrouble extends Error {}

const PROBLEMS = {
  blocked: "The microphone is blocked here. Allow it in the site settings next to the address, or open Genie in Chrome.",
  dismissed: "Genie needs the microphone to hear you. Tap the mic again and choose Allow.",
  missing: "No microphone found. Plug one in, or type instead.",
  busy: "Another app is using the microphone. Close it, or type instead.",
  insecure: "The microphone only works on a secure (https) page. Type instead.",
  service: "This browser can't turn speech into text. Open Genie in Chrome, or type instead.",
  silent: "The browser's speech service didn't answer. Try again, or type instead.",
};
export const trouble = (kind: keyof typeof PROBLEMS) => new MicTrouble(PROBLEMS[kind]);

const permission = async () => {
  try {
    return (await navigator.permissions.query({ name: "microphone" as PermissionName })).state;
  } catch {
    return "unknown"; // not every browser can say
  }
};

/** Opens the microphone. The first time, the browser asks the user. */
export async function openMic(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw trouble("insecure");
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    const { name } = e as DOMException;
    if (name === "NotFoundError") throw trouble("missing");
    if (name === "NotReadableError") throw trouble("busy");
    throw trouble((await permission()) === "prompt" ? "dismissed" : "blocked");
  }
}

export const closeMic = (mic: MediaStream) => mic.getTracks().forEach((t) => t.stop());

const LONGEST_MS = 28_000; // Sarvam takes up to 30 seconds
const GIVE_UP_MS = 7_000, PAUSE_MS = 1_300;

export type Ear = { stop: () => void; cancel: () => void };

/** Records until a pause, or until `ear.stop()`. Null if nobody spoke. */
export function record(mic: MediaStream, sound: AudioContext, ear: Ear): Promise<Blob | null> {
  return new Promise((resolve) => {
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"].find((t) => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(mic, { mimeType, audioBitsPerSecond: 48_000 });
    const chunks: Blob[] = [];
    const source = sound.createMediaStreamSource(mic), meter = sound.createAnalyser(), wave = new Float32Array(meter.fftSize);
    source.connect(meter);

    const started = performance.now();
    let spoke = false, lastLoud = started, room = 1;
    const listen = setInterval(() => {
      const now = performance.now();
      if (sound.state === "running") {
        meter.getFloatTimeDomainData(wave);
        const loudness = Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length);
        room = Math.min(room * 1.01, Math.max(loudness, 0.001)); // the quietest it has been lately
        if (loudness > Math.min(0.05, Math.max(0.01, room * 3))) { spoke = true; lastLoud = now; }
        if (spoke ? now - lastLoud > PAUSE_MS : now - started > GIVE_UP_MS) ear.stop();
      }
      if (now - started > LONGEST_MS) ear.stop();
    }, 60);

    ear.stop = ear.cancel = () => { if (recorder.state !== "inactive") recorder.stop(); };
    recorder.ondataavailable = (e) => { chunks.push(e.data); };
    recorder.onstop = () => {
      clearInterval(listen);
      source.disconnect();
      closeMic(mic);
      // If the sound level can't be read, the recording is sent anyway.
      resolve(spoke || sound.state !== "running" ? new Blob(chunks, { type: recorder.mimeType }) : null);
    };
    recorder.start();
  });
}
