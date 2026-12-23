// Asking for the microphone, and passing on what it hears.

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

export type Ear = { stop: () => void; cancel: () => void };

/** Passes on what the microphone hears, a tenth of a second at a time. Gives back how to stop. */
export async function listenIn(mic: MediaStream, sound: AudioContext, onSound: (piece: ArrayBuffer) => void): Promise<() => void> {
  await sound.audioWorklet.addModule("/pcm-worklet.js"); // loading it again does nothing
  const source = sound.createMediaStreamSource(mic), pieces = new AudioWorkletNode(sound, "pcm", { numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
  pieces.port.onmessage = (e: MessageEvent<ArrayBuffer>) => onSound(e.data);
  source.connect(pieces);
  return () => { source.disconnect(); pieces.port.onmessage = null; pieces.port.close(); };
}
