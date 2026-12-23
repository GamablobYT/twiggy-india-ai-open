import { z } from "zod";
import { AppError } from "@/core/errors";
import { rateLimit, readQuery, requireUser, route } from "@/core/http";
import { getSettings, voiceModes } from "@/core/settings";
import { MAX_AUDIO_BYTES, transcribe, VOICE_LANGUAGES } from "@/core/speech";

export const maxDuration = 30;
const query = z.object({ language: z.enum(VOICE_LANGUAGES) });

/** Turns one recording into text. The page then sends that text like a typed message. */
export const POST = route(async (req) => {
  await requireUser(req);
  rateLimit(req, "hear", 20);
  const { language } = readQuery(req, query);
  const settings = await getSettings(), { input, backup } = voiceModes(settings), service = input === "browser" ? backup : input;
  if (!service) throw new AppError("VOICE_FAILED", "Voice just changed. Reload the page and try again.");
  const type = req.headers.get("content-type") ?? "";
  if (!/^audio\/(webm|mp4|ogg)\b/.test(type)) throw new AppError("INVALID_INPUT", "Send a webm, mp4 or ogg recording.");
  if (Number(req.headers.get("content-length")) > MAX_AUDIO_BYTES) throw new AppError("INVALID_INPUT", "That recording is too long.");
  const audio = await req.arrayBuffer();
  if (!audio.byteLength || audio.byteLength > MAX_AUDIO_BYTES) throw new AppError("INVALID_INPUT", "That recording is empty or too long.");
  try {
    return { text: await transcribe(service, new Blob([audio], { type }), language, settings) };
  } catch (e) {
    console.error(e);
    throw new AppError("VOICE_FAILED", "Couldn't turn that into text just now. Try again, or type instead.");
  }
});
